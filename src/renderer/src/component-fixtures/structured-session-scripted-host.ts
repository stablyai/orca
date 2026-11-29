// An in-memory host for chat fixtures: it answers the structured-session reads and replies a chat pane
// makes through `window.api.runtime`, from a per-chat script. Nothing runs; every request is inert.
import { retireStructuredAgentSessionReadOwner } from '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../shared/agent-session/requests/agent-session-current-requests-capability'
import type { AgentSessionCurrentRequestsMarker } from '../../../shared/agent-session/requests/agent-session-current-requests-wire'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryPage } from '../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export const LOCAL: RuntimeClientTarget = { kind: 'local' }
const EPOCH = 'fixture-epoch'

/** How the scripted host answers this chat's first current-requests read. */
type FirstRead = 'answer' | 'late' | 'fail' | 'never'
/** What the host says to an Allow or Deny. */
type Reply = 'accept' | 'stale' | 'slow'

export type ScriptedChat = {
  sessionId: string
  /** The approval history shows as pending, or none. */
  historyPrompt: string | null
  /** Whether the host still has that approval open. */
  live: boolean
  /** The host's actionable list on the history page; undefined is an older host or an over-limit list. */
  actionable?: string[]
  firstRead: FirstRead
  reply: Reply
}

type Step = { at: number; session: string; step: string; cards: string; authority: string }

function approvalItem(itemId: string, revision = 1, resolved = false): AgentJournalRenderItem {
  return {
    itemId,
    revision,
    sequence: revision + 1,
    observedAt: 0,
    body: {
      kind: 'approval',
      title: 'Run a command?',
      detail: 'echo fixture (inert: nothing runs)',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      resolution: resolved
        ? { state: 'resolved', selectedOptionId: 'allow', resolvedBy: null, resolvedAt: 0 }
        : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function markerFor(sessionId: string, revision: number): AgentSessionCurrentRequestsMarker {
  return {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId,
    epoch: EPOCH,
    publisher: 'fixture-host',
    revision,
    owner: 'fixture-owner',
    version: `${sessionId}:v${revision}`
  }
}

function historyPage(chat: ScriptedChat): AgentSessionHistoryPage {
  const items = chat.historyPrompt ? [approvalItem(chat.historyPrompt)] : []
  const newest = items.length ? 2 : 1
  return {
    sessionId: chat.sessionId,
    epoch: EPOCH,
    fence: 1,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: items.length ? { epoch: EPOCH, sequence: 2 } : null,
      newest: items.length ? { epoch: EPOCH, sequence: newest } : null,
      nextCursor: { epoch: EPOCH, sequence: newest }
    },
    liveCursor: { epoch: EPOCH, sequence: newest },
    hasOlder: false,
    hasNewer: false,
    ...(chat.actionable ? { actionablePromptIds: chat.actionable } : {})
  }
}

const ok = <T>(result: T): RuntimeRpcResponse<T> => ({
  id: 'fixture',
  ok: true,
  result,
  _meta: { runtimeId: 'fixture-runtime' }
})
const failure = (code: string, message: string): RuntimeRpcResponse<never> => ({
  id: 'fixture',
  ok: false,
  error: { code, message }
})

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** The in-memory host: one script per chat, a log of what each step drew, and manual steps. */
function createScriptedHost() {
  const chats = new Map<string, ScriptedChat>()
  const streams = new Map<string, (response: RuntimeRpcResponse<unknown>) => void>()
  const heldReads = new Map<string, () => void>()
  const revisions = new Map<string, number>()
  let log: readonly Step[] = []
  const listeners = new Set<() => void>()
  const started = performance.now()
  const changed = () => listeners.forEach((listener) => listener())
  const marker = (sessionId: string) => markerFor(sessionId, revisions.get(sessionId) ?? 1)
  const currentItems = (chat: ScriptedChat) =>
    chat.live && chat.historyPrompt ? [approvalItem(chat.historyPrompt)] : []

  const emit = (sessionId: string, items: AgentJournalRenderItem[], sequence: number) =>
    streams.get(sessionId)?.(
      ok({
        type: 'batch',
        sessionId,
        fence: 1,
        batch: { cursor: { epoch: EPOCH, sequence }, items, removedItemIds: [], submissions: [] },
        currentRequests: marker(sessionId)
      })
    )

  const call = async (args: { method: string; params?: unknown }) => {
    const params = fields(args.params)
    const sessionId = text(params.sessionId) ?? text(fields(params.envelope).sessionId) ?? ''
    const chat = chats.get(sessionId)
    if (!chat) {
      return failure('method_not_found', `fixture host does not answer ${args.method}`)
    }
    if (args.method === 'agentSession.history') {
      return ok({ ok: true, page: historyPage(chat) })
    }
    if (args.method === 'agentSession.currentRequests') {
      const answer = () =>
        ok({
          marker: marker(sessionId),
          json: JSON.stringify(currentItems(chat)),
          nextCursor: null
        })
      if (chat.firstRead === 'never') {
        return new Promise<never>(() => {})
      }
      if (chat.firstRead === 'fail') {
        // Transport failure once; the reader's retry gets the answer.
        chat.firstRead = 'answer'
        throw new Error('fixture: connection reset')
      }
      if (chat.firstRead === 'late') {
        return new Promise((resolve) => heldReads.set(sessionId, () => resolve(answer())))
      }
      return answer()
    }
    if (args.method === 'agentSession.respondToApproval') {
      const itemId = text(params.itemId) ?? ''
      if (chat.reply === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 2_500))
      }
      if (chat.reply === 'stale' || !chat.live || itemId !== chat.historyPrompt) {
        return ok({
          ok: false,
          refusal: {
            code: 'agent_session_already_resolved',
            message: `Item ${itemId} was already resolved.`,
            details: { reason: 'promptAlreadyResolved', currentRevision: 2 }
          }
        })
      }
      chat.live = false
      revisions.set(sessionId, (revisions.get(sessionId) ?? 1) + 1)
      setTimeout(() => emit(sessionId, [approvalItem(itemId, 2, true)], 3), 0)
      return ok({
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: EPOCH, sequence: 3 },
        value: { itemId, revision: 2, resolution: approvalItem(itemId, 2, true).body }
      })
    }
    return failure('method_not_found', `fixture host does not answer ${args.method}`)
  }

  const subscribe = async (
    args: { method: string; params?: unknown },
    callback: (response: RuntimeRpcResponse<unknown>) => void
  ) => {
    const sessionId = text(fields(args.params).sessionId) ?? ''
    if (args.method === 'agentSession.subscribe' && chats.has(sessionId)) {
      streams.set(sessionId, callback)
    }
    return {
      unsubscribe: () => {
        if (streams.get(sessionId) === callback) {
          streams.delete(sessionId)
        }
      },
      sendBinary: () => {}
    }
  }

  return {
    install(): void {
      Object.assign(window.api.runtime, { call, subscribe })
    },
    script(chat: ScriptedChat): void {
      retireStructuredAgentSessionReadOwner(chat.sessionId, LOCAL)
      chats.set(chat.sessionId, { ...chat })
      revisions.set(chat.sessionId, 1)
    },
    /** The opening frame: an empty batch naming the host's current-requests marker. */
    marker(sessionId: string): void {
      emit(sessionId, [], chats.get(sessionId)?.historyPrompt ? 2 : 1)
    },
    /** The late first read lands. */
    release(sessionId: string): void {
      heldReads.get(sessionId)?.()
      heldReads.delete(sessionId)
    },
    /** The stream resolves the approval elsewhere (another device answered it). */
    resolveElsewhere(sessionId: string): void {
      const chat = chats.get(sessionId)
      if (!chat?.historyPrompt) {
        return
      }
      chat.live = false
      revisions.set(sessionId, (revisions.get(sessionId) ?? 1) + 1)
      emit(sessionId, [approvalItem(chat.historyPrompt, 2, true)], 3)
    },
    record(step: Omit<Step, 'at'>): void {
      const last = log.findLast((entry) => entry.session === step.session)
      if (last && last.cards === step.cards && last.authority === step.authority) {
        return
      }
      log = [...log, { ...step, at: Math.round(performance.now() - started) }]
      changed()
    },
    subscribeLog(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getLog: () => log
  }
}

export const host = createScriptedHost()
let hostInstalled = false
export function installHost(): void {
  if (!hostInstalled) {
    host.install()
    hostInstalled = true
  }
}
