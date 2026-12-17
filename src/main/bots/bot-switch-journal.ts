import { retryWhileWaiting, type Pending } from './bot-switch-retry'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../shared/agent-session/failures/agent-session-write-notice-copy'
import type { StructuredAgentSessionTargetSelection as Picked } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { randomUUID } from 'node:crypto'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { syncSwitchDirectory } from './bot-switch-directory'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { SetTargetSelectionParams } from '../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { structuredTargetSelectionsEqual } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'

export type ConfirmBotSwitch = (request: {
  bot: string
  name: string
  session: string
  wholeBot: boolean
  agent: string
  model?: string
  effort?: string
  signal?: AbortSignal
}) => Promise<boolean>

const Journal = lazyZodSchema(() => {
  const pick = SetTargetSelectionParams.shape.targetSelection
    .unwrap()
    .extend({ botChatOnly: z.literal(true).optional() })
    .nullable()
  return z.strictObject({
    id: z.uuid(),
    bot: z.string().min(1),
    rows: z.array(
      z.strictObject({
        session: z.string().min(1),
        provider: z.string(),
        before: pick,
        planned: pick
      })
    )
  })
})

type Batch = z.infer<typeof Journal>
type Store = Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>
type Publish = (sessionId: string) => void | Promise<void>
type Slot = {
  stopped?: boolean
  file: string
  pending?: Pending
  cleanup?: boolean
  active: Map<string, number>
}
const slots = new WeakMap<Store, Slot>()
const openings = new WeakMap<Store, Promise<void>>()

// Reserve synchronously through the last asynchronous write. A batch cannot snapshot an in-flight pick.
export function enterBotChat(store: Store, session: string, owner?: string) {
  const slot = slots.get(store)
  if (!slot) {
    return () => {}
  }
  if (slot.stopped) {
    return null
  }
  const pending = slot.pending
  if (pending?.sessions.has(session) && pending.id !== owner) {
    if (pending.recover) {
      void pending.recover().catch(() => undefined)
    }
    return null
  }
  slot.active.set(session, (slot.active.get(session) ?? 0) + 1)
  return () => {
    const count = (slot.active.get(session) ?? 1) - 1
    if (count) {
      slot.active.set(session, count)
    } else {
      slot.active.delete(session)
    }
  }
}

// A room post survives restart, but its automation's withdrawal callback does not.
// Own the seat before persisting anything and through admission, including across room unlock.
export function enterAutomationSeat(store: Store, session: string) {
  const leave = enterBotChat(store, session)
  if (!leave) {
    throw new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
  }
  return leave
}

export class BotSwitchStoreRetired extends Error {}

// Group delivery already owns a durable reservation. Leave it pending until the switch releases.
export async function waitForBotSwitch(store: Store, session: string) {
  const slot = slots.get(store)
  const pending = slot?.pending
  if (pending?.sessions.has(session)) {
    pending.waiting = true
    retryWhileWaiting(pending)
    await pending.released
  }
  if (slot?.stopped) {
    throw new BotSwitchStoreRetired(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
  }
}

// Retire before the next store can reuse the same journal path. Leave failed
// transactions on disk for the next owner, without admitting stale waiters.
export async function stopBotSwitchJournal(store: Store) {
  // An install timeout can detach startup before recovery registers its slot.
  await openings.get(store)?.catch(() => undefined)
  const slot = slots.get(store)
  if (!slot) {
    return
  }
  slot.stopped = true
  const pending = slot.pending
  if (pending) {
    pending.stopped = true
    clearTimeout(pending.timer)
    pending.recover = undefined
    await pending.writing?.catch(() => undefined)
    await pending.running?.catch(() => undefined)
    pending.release()
  }
}

async function retire(slot: Slot, committed: boolean) {
  // Never leave a rolled-back journal capable of undoing a later identical independent pick.
  if (!committed) {
    try {
      await renameFileWithWindowsRetryAsync(slot.file, `${slot.file}.retired`)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    // Also sync on retry after a successful rename followed by failed fsync.
    await syncSwitchDirectory(slot.file)
  }
  try {
    await rm(committed ? slot.file : `${slot.file}.retired`, { force: true })
  } catch {
    slot.cleanup = true
  }
}

async function restore(store: Store, batch: Batch): Promise<void> {
  for (const row of batch.rows) {
    const record = store.getRecord(row.session)
    if (
      !record ||
      record.provider !== row.provider ||
      !structuredTargetSelectionsEqual(record.stagedTargetSelection, row.planned ?? undefined) ||
      structuredTargetSelectionsEqual(record.stagedTargetSelection, row.before ?? undefined)
    ) {
      continue
    }
    await store.updateRecord(
      row.session,
      {
        kind: 'staged-target-selection',
        targetSelection: row.before,
        now: Date.now()
      },
      () => {
        if (store.getRecord(row.session) !== record) {
          throw new Error('Chat changed during provider recovery')
        }
      }
    )
    const restored = store.getRecord(row.session)
    if (
      !restored ||
      !structuredTargetSelectionsEqual(restored.stagedTargetSelection, row.before ?? undefined)
    ) {
      throw new Error('Incomplete bot provider recovery')
    }
  }
}

// Recover before the host can admit a send. The Home write carries the commit ID.
async function initialize(
  store: Store,
  directory: string,
  committed: (bot: string) => string | undefined = () => undefined,
  publish?: Publish
) {
  const file = join(directory, 'bot-provider-switch.json')
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return null
  })
  const slot: Slot = { file, active: new Map() }
  if (raw !== null) {
    const batch = Journal.parse(JSON.parse(raw))
    const saved = committed(batch.bot) === batch.id
    const recovery = ownBatch(store, slot, batch)
    // Known sessions remain fenced by the pending batch; unrelated chats may start.
    await recovery.finish(saved, publish).catch(() => {
      if (slot.pending) {
        slot.pending.waiting = true
        retryWhileWaiting(slot.pending)
      }
    })
  }
  slots.set(store, slot)
}

export function openBotSwitchJournal(...args: Parameters<typeof initialize>) {
  const [store] = args
  const existing = openings.get(store)
  if (existing) {
    return existing
  }
  const opening = initialize(...args).catch((error: unknown) => {
    openings.delete(store)
    throw new Error(
      'Cannot identify affected chats. Restore bot-provider-switch.json from the same profile snapshot or repair its permissions before retrying.',
      { cause: error }
    )
  })
  openings.set(store, opening)
  return opening
}

export async function beginBotSwitch(
  store: Store,
  bot: string,
  rows: { session: string; provider: string; before: Picked | null; planned: Picked | null }[]
) {
  const slot = slots.get(store)
  if (!slot || slot.stopped || slot.pending || rows.some((row) => slot.active.has(row.session))) {
    if (slot?.pending?.recover) {
      await slot.pending.recover()
    }
    return null
  }
  const batch = Journal.parse({ id: randomUUID(), bot, rows })
  const owned = ownBatch(store, slot, batch)
  owned.pending.writing = writeJournal(slot, batch, owned)
  await owned.pending.writing
  return slot.stopped ? null : { id: batch.id, finish: owned.finish }
}

async function writeJournal(slot: Slot, batch: Batch, owned: ReturnType<typeof ownBatch>) {
  const temp = `${slot.file}.${batch.id}.tmp`
  try {
    if (slot.cleanup) {
      await rm(slot.file, { force: true })
      await rm(`${slot.file}.retired`, { force: true })
      slot.cleanup = false
    }
    await writeFile(temp, JSON.stringify(batch), { mode: 0o600, flush: true, flag: 'wx' })
    await renameFileWithWindowsRetryAsync(temp, slot.file)
  } catch (error) {
    owned.pending.release()
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  try {
    await syncSwitchDirectory(slot.file)
  } catch (error) {
    // No staging has happened. Retire the visible journal before admitting new picks.
    await owned.finish(false)
    throw error
  }
}

function ownBatch(store: Store, slot: Slot, batch: Batch) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const pending: Pending = {
    id: batch.id,
    sessions: new Set(batch.rows.map((row) => row.session)),
    released: promise,
    release: () => {
      clearTimeout(pending.timer)
      pending.recover = undefined
      slot.pending = undefined
      resolve()
    }
  }
  slot.pending = pending
  const complete = async (committed: boolean, publish: Publish) => {
    if (!committed) {
      await restore(store, batch)
    }
    for (const row of batch.rows) {
      await publish(row.session)
    }
    await retire(slot, committed)
    pending.release()
  }
  return {
    pending,
    async finish(committed: boolean, publish: Publish = () => {}) {
      const recover = () => {
        if (pending.stopped) {
          return Promise.reject(new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending))
        }
        pending.running ??= complete(committed, publish).catch((error: unknown) => {
          pending.running = undefined
          throw error
        })
        return pending.running
      }
      try {
        await recover()
      } catch {
        pending.recover = recover
        try {
          await recover()
        } finally {
          pending.waiting = true
          retryWhileWaiting(pending)
        }
      }
    }
  }
}
