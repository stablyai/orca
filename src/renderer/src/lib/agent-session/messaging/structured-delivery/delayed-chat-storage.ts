import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { AgentSessionSelectionSchema } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import * as z from 'zod'
import {
  committedTransaction,
  indexedDbConnection,
  settledRequest
} from '@/app-shell/storage/indexeddb-connection'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  AgentSessionOptions,
  MAX_BLOCKS,
  MAX_PROMPT_BYTES,
  MAX_SKILL_REFS,
  SendBody,
  SendSkillRef
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  PickedAgent,
  StructuredAgent
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { Identifier } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-identifiers'

export const MAX_CHAT_DELAY_SECONDS = 24 * 60 * 60

// Save data only. The live chat supplies the transport, including after a restart.
export const timerRecord = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1),
      revision: z.number().int().positive(),
      state: z.enum(['armed', 'held', 'sending']),
      claimId: z.string().min(1).max(64).optional(),
      issued: z.literal(true).optional(),
      scheduledAt: z.number().int().nonnegative(),
      dueAt: z.number().int().positive(),
      text: z.string().max(MAX_PROMPT_BYTES),
      delayed: z
        .object({
          epoch: Identifier('Invalid conversation epoch'),
          agent: StructuredAgent,
          turnId: Identifier('Invalid turn id').optional()
        })
        .strict(),
      attachments: z
        .array(
          z
            .object({
              path: z.string().min(1).max(4096),
              previewUri: z.string(),
              connectionId: z.string().optional()
            })
            .strict()
        )
        .max(MAX_BLOCKS),
      options: AgentSessionOptions.optional(),
      selection: AgentSessionSelectionSchema.optional(),
      optionsAgent: z.string().optional(),
      targetSelection: PickedAgent.extend({ options: AgentSessionOptions.optional() }).optional(),
      skills: z.array(SendSkillRef).max(MAX_SKILL_REFS).optional()
    })
    .strict()
    .refine(
      (row) =>
        row.dueAt <= row.scheduledAt + MAX_CHAT_DELAY_SECONDS * 1000 &&
        row.dueAt > row.scheduledAt &&
        (row.text.trim() !== '' || row.attachments.length > 0)
    )
)

export type ChatTimerRecord = z.infer<typeof timerRecord>

export function validMessage(row: ChatTimerRecord) {
  return SendBody.safeParse(structuredAgentSessionSendBody(row.text, row.attachments, row.skills))
    .success
}

export function validDelay(ms: number) {
  return Number.isSafeInteger(ms) && ms >= 1000 && ms <= MAX_CHAT_DELAY_SECONDS * 1000
}

export type TimerStore = {
  isCurrent?: () => boolean
  scope?: string
  subscribe?: (changed: () => void) => () => void
  load: () => Promise<ChatTimerRecord[]>
  read: (id: string) => Promise<ChatTimerRecord | undefined>
  replace: (before: ChatTimerRecord | null, next: ChatTimerRecord | null) => Promise<boolean>
}

// pagehide can destroy the renderer before an IndexedDB continuation runs.
// Only the exact unissued attempt can be recovered. Another window may have won the same revision.
const withdrawalKey = (id: string) => `orca:chatTimer:withdrawn:${id}`

export function noteUnissuedTimer(claim: ChatTimerRecord) {
  if (claim.claimId) {
    try {
      localStorage.setItem(withdrawalKey(claim.id), claim.claimId)
    } catch {
      // No positive evidence: restore as unknown and never replay.
    }
  }
}

export function wasUnissuedTimer(record: ChatTimerRecord) {
  if (record.state !== 'sending' || !record.claimId) {
    return false
  }
  try {
    return localStorage.getItem(withdrawalKey(record.id)) === record.claimId
  } catch {
    return false
  }
}

const STORE = 'timers'
let channel: BroadcastChannel | undefined

function timerChannel() {
  if (typeof BroadcastChannel !== 'undefined') {
    channel ??= new BroadcastChannel('orca-native-chat-delayed-sends')
  }
  return channel
}
let database: (() => Promise<IDBDatabase>) | undefined
function openDatabase() {
  database ??= indexedDbConnection(indexedDB, 'orca-native-chat-delayed-sends', 1, (db) => {
    db.createObjectStore(STORE)
  })
  return database()
}

export function chatTimerStore(
  profile: string | null,
  target: RuntimeClientTarget,
  sessionId: string,
  isCurrent?: () => boolean
): TimerStore {
  const scope = JSON.stringify([
    profile,
    target.kind === 'local' ? null : target.environmentId,
    sessionId
  ])
  return {
    isCurrent,
    scope,
    subscribe(changed) {
      const notify = (event: MessageEvent<unknown>) => {
        if (event.data === scope) {
          changed()
        }
      }
      const shared = timerChannel()
      shared?.addEventListener('message', notify)
      return () => shared?.removeEventListener('message', notify)
    },
    async read(id) {
      const storage = (await openDatabase()).transaction(STORE).objectStore(STORE)
      const result = timerRecord.safeParse(await settledRequest(storage.get([scope, id])))
      return result.success && result.data.id === id ? result.data : undefined
    },
    async load() {
      const storage = (await openDatabase()).transaction(STORE).objectStore(STORE)
      const rows: unknown[] = await settledRequest(
        storage.getAll(IDBKeyRange.bound([scope], [scope, []]))
      )
      return rows.flatMap((row) => {
        const parsed = timerRecord.safeParse(row)
        return parsed.success ? [parsed.data] : []
      })
    },
    async replace(before, next) {
      const id = before?.id ?? next?.id
      if (!id || (next && (next.id !== id || !timerRecord.safeParse(next).success))) {
        throw new Error('Invalid delayed message')
      }
      const key = [scope, id]
      const transaction = (await openDatabase()).transaction(STORE, 'readwrite')
      const committed = committedTransaction(transaction)
      const storage = transaction.objectStore(STORE)
      const check = storage.get(key)
      let changed = false
      // Only one window can claim this revision, even when both saw the deadline.
      check.onsuccess = () => {
        if (
          before
            ? check.result?.revision !== before.revision ||
              check.result?.claimId !== before.claimId ||
              check.result?.issued !== before.issued ||
              (next?.issued && check.result?.state !== 'sending')
            : check.result !== undefined
        ) {
          return
        }
        if (next) {
          storage.put(next, key)
        } else {
          storage.delete(key)
        }
        changed = true
      }
      await committed
      if (changed) {
        if (before && wasUnissuedTimer(before)) {
          try {
            localStorage.removeItem(withdrawalKey(id))
          } catch {
            // The marker is inert once its claim is gone.
          }
        }
        timerChannel()?.postMessage(scope)
      }
      return changed
    }
  }
}

// Read keys only. A window may restore an inactive chat long before it mounts the composer.
export async function savedChatTimerAddresses() {
  const storage = (await openDatabase()).transaction(STORE).objectStore(STORE)
  const keys = await settledRequest(storage.getAllKeys())
  const scopes = new Set(
    keys.flatMap((key) => (Array.isArray(key) && typeof key[0] === 'string' ? [key[0]] : []))
  )
  const results = []
  for (const scope of scopes) {
    try {
      const parsed: unknown = JSON.parse(scope)
      if (!Array.isArray(parsed) || parsed.length !== 3) {
        continue
      }
      const [profile, host, sessionId] = parsed
      if (
        typeof profile === 'string' &&
        (host === null || typeof host === 'string') &&
        typeof sessionId === 'string'
      ) {
        results.push({ profile, host, sessionId })
      }
    } catch {
      continue
    }
  }
  return results
}
