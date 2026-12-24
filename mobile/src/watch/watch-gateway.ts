import type {
  WatchCommand,
  WatchHost,
  WatchReply,
  WatchSnapshot,
  WatchSuggestedItemReply,
  WatchThreadPage
} from './watch-contract'
import { watchCommandSchema } from './watch-contract'
import { createWatchCommandDedupe } from './watch-command-dedupe'
import { findLiveWatchThread, type WatchThreadTarget } from './watch-thread-target'
import type { WatchAgentAction } from './watch-agent-control'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import { buildWatchSnapshot, parseWatchSessionKey, type WatchSnapshotInput } from './watch-snapshot'

export const WATCH_PUSH_INTERVAL_MS = 2_000

export type WatchGatewaySources = Pick<
  WatchSnapshotInput,
  'chats' | 'terminals' | 'prompts' | 'feed' | 'bots' | 'needsYou' | 'usage' | 'items'
>

export type WatchSendOutcome =
  | 'accepted'
  | 'queued'
  | 'rejected'
  | 'unknown'
  | 'unavailable'
  | 'no-fence'
  | 'stale-target'
  | 'not-found'

export type WatchSendResult = {
  outcome: WatchSendOutcome
  detail?: string
  messageId?: string
}

export type WatchGatewayHandlers = {
  now: () => number
  hosts: () => ReadonlyArray<WatchHost>
  sources: () => WatchGatewaySources
  /** False while the read that lists this thread kind has not finished. Omitted means the caller already settled. */
  hostLoaded?: (hostId: string, kind: 'chat' | 'term' | 'item') => boolean
  respond: (
    hostId: string,
    input: { promptId: string; optionId: string; clientOperationId: string }
  ) => Promise<
    | { ok: true }
    | { ok: false; reason: 'stale' | 'not_found' | 'rejected' | 'unavailable' | 'unknown' }
  >
  sendChat: (
    target: WatchThreadTarget,
    text: string,
    clientOperationId: string
  ) => Promise<WatchSendResult>
  sendTerminal: (
    hostId: string,
    target: { workspaceId?: string; paneKey: string },
    text: string
  ) => Promise<WatchSendResult>
  sendItem?: (
    target: WatchThreadTarget,
    text: string,
    requestId: string,
    suggested?: WatchSuggestedItemReply
  ) => Promise<WatchSendResult>
  readHistory?: (target: WatchThreadTarget, before?: string) => Promise<WatchThreadPage | null>
  controlAgent?: (target: WatchThreadTarget, action: WatchAgentAction) => Promise<WatchSendResult>
  openSession: (target: {
    hostId: string
    kind?: WatchThreadTarget['kind']
    id?: string
    workspaceId?: string
    paneKey?: string
  }) => void
  push: (snapshot: WatchSnapshot) => void
  schedule: (delayMs: number, run: () => void) => () => void
}

export function watchSendOutcomeFromHost(outcome: string): WatchSendOutcome {
  if (
    outcome === 'accepted' ||
    outcome === 'queued' ||
    outcome === 'rejected' ||
    outcome === 'unknown' ||
    outcome === 'unavailable' ||
    outcome === 'no-fence'
  ) {
    return outcome
  }
  return 'unavailable'
}

function failure(
  id: string,
  reason: Extract<WatchReply, { ok: false }>['reason'],
  detail?: string
): WatchReply {
  return detail ? { v: 1, id, ok: false, reason, detail } : { v: 1, id, ok: false, reason }
}

function success(id: string, snapshot: WatchSnapshot): WatchReply {
  return { v: 1, id, ok: true, snapshot }
}

function commandId(raw: unknown): string {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('id' in raw) ||
    typeof raw.id !== 'string' ||
    raw.id.length === 0
  ) {
    return 'invalid'
  }
  return raw.id
}

function needsInputKey(snapshot: WatchSnapshot): string {
  if (snapshot.needsYou) {
    return JSON.stringify(snapshot.needsYou.map(({ hostId, key }) => [hostId, key]).sort())
  }
  return snapshot.sessions
    .filter((session) => session.status === 'needs-input')
    .map((session) => session.key)
    .join('\n')
}

export function createWatchGatewayController(handlers: WatchGatewayHandlers) {
  const dedupe = createWatchCommandDedupe(handlers.now)
  let lastPushAt: number | null = null
  let lastNeeds = ''
  let cancelTimer: (() => void) | null = null

  function current(): WatchSnapshot {
    const sources = handlers.sources()
    return buildWatchSnapshot({
      now: handlers.now(),
      hosts: handlers.hosts(),
      ...sources
    })
  }

  function cancelScheduledPush() {
    cancelTimer?.()
    cancelTimer = null
  }

  function emit(snapshot: WatchSnapshot, immediate: boolean) {
    const needs = needsInputKey(snapshot)
    const needsChanged = needs !== lastNeeds
    lastNeeds = needs
    const elapsed = lastPushAt === null ? WATCH_PUSH_INTERVAL_MS : handlers.now() - lastPushAt
    if (immediate || needsChanged || elapsed >= WATCH_PUSH_INTERVAL_MS) {
      cancelScheduledPush()
      handlers.push(snapshot)
      lastPushAt = handlers.now()
      return
    }
    if (cancelTimer) {
      return
    }
    cancelTimer = handlers.schedule(WATCH_PUSH_INTERVAL_MS - elapsed, () => {
      cancelTimer = null
      emit(current(), true)
    })
  }

  function connection(hostId: string): WatchHost['connection'] | null {
    return handlers.hosts().find((host) => host.hostId === hostId)?.connection ?? null
  }

  function hostReady(hostId: string, id: string): WatchReply | null {
    const state = connection(hostId)
    if (state === 'connected') {
      return null
    }
    // Still dialing after a cold wake: the watch retries this id. A known-down host is final.
    return failure(
      id,
      state === null || state === 'connecting' ? 'phone_unavailable' : 'unavailable'
    )
  }

  async function execute(command: WatchCommand): Promise<WatchReply> {
    if (command.type === 'refresh') {
      const snapshot = current()
      emit(snapshot, true)
      return success(command.id, snapshot)
    }
    if (command.type === 'openHost') {
      if (!connection(command.hostId)) {
        return failure(command.id, 'not_found')
      }
      handlers.openSession({ hostId: command.hostId })
      return success(command.id, current())
    }
    if (command.type === 'openOnPhone') {
      const parsed = parseWatchSessionKey(command.sessionKey)
      if (!parsed) {
        return failure(command.id, 'invalid')
      }
      const live = findLiveWatchThread(handlers.sources(), command.sessionKey)
      const id = live?.id ?? parsed.id
      handlers.openSession({
        hostId: parsed.hostId,
        kind: parsed.kind,
        id,
        ...(live?.workspaceId ? { workspaceId: live.workspaceId } : {}),
        ...(parsed.kind === 'term' ? { paneKey: parsed.id } : {}),
        ...(parsed.kind === 'chat' ? { paneKey: chatPaneKey(id) } : {})
      })
      return success(command.id, current())
    }
    if (command.type === 'respond') {
      const blocked = hostReady(command.hostId, command.id)
      if (blocked) {
        return blocked
      }
      const result = await handlers.respond(command.hostId, {
        promptId: command.promptId,
        optionId: command.optionId,
        clientOperationId: command.id
      })
      return result.ok ? success(command.id, current()) : failure(command.id, result.reason)
    }
    const parsed = parseWatchSessionKey(command.sessionKey)
    if (!parsed) {
      return failure(command.id, 'invalid')
    }
    const live = findLiveWatchThread(handlers.sources(), command.sessionKey)
    if (!live && !connection(parsed.hostId)) {
      return failure(command.id, 'not_found')
    }
    const blocked = hostReady(parsed.hostId, command.id)
    if (blocked) {
      return blocked
    }
    if (!live) {
      if (handlers.hostLoaded && !handlers.hostLoaded(parsed.hostId, parsed.kind)) {
        return failure(command.id, 'phone_unavailable')
      }
      return failure(
        command.id,
        'not_found',
        command.type === 'send'
          ? 'This conversation is no longer available on the host.'
          : undefined
      )
    }
    if (command.type === 'send' && command.suggestedItemReply && live.kind !== 'item') {
      return failure(command.id, 'invalid')
    }
    if (command.type === 'history') {
      try {
        const history = await handlers.readHistory?.(live, command.before)
        return history
          ? { v: 1, id: command.id, ok: true, history }
          : failure(command.id, 'unavailable')
      } catch {
        return failure(command.id, 'unavailable')
      }
    }
    const result =
      command.type === 'stop' || command.type === 'continue'
        ? (command.type === 'stop' ? live.canStop : live.kind === 'chat') &&
          (await handlers.controlAgent?.(live, command.type))
        : live.kind === 'chat'
          ? await handlers.sendChat(live, command.text, command.id)
          : live.kind === 'item'
            ? await handlers.sendItem?.(live, command.text, command.id, command.suggestedItemReply)
            : await handlers.sendTerminal(
                live.hostId,
                { workspaceId: live.workspaceId, paneKey: live.id },
                command.text
              )
    if (!result) {
      return failure(command.id, 'unavailable')
    }
    if (result.outcome === 'accepted' || result.outcome === 'queued') {
      return {
        ...success(command.id, current()),
        ...(result.messageId ? { messageId: result.messageId } : {})
      }
    }
    return failure(
      command.id,
      result.outcome === 'not-found'
        ? 'not_found'
        : result.outcome === 'rejected' || result.outcome === 'unknown'
          ? result.outcome
          : 'unavailable',
      result.detail ??
        (result.outcome === 'not-found' ? 'This conversation is closed or was removed.' : undefined)
    )
  }

  return {
    publish() {
      emit(current(), false)
    },
    handleCommand(raw: unknown): Promise<WatchReply> {
      const parsed = watchCommandSchema.safeParse(raw)
      if (!parsed.success) {
        return Promise.resolve(failure(commandId(raw), 'invalid'))
      }
      if (parsed.data.type === 'send' && !parsed.data.text.trim()) {
        return Promise.resolve(failure(parsed.data.id, 'invalid'))
      }
      return dedupe.run(parsed.data.id, () => execute(parsed.data))
    },
    stop() {
      cancelScheduledPush()
    }
  }
}

export type WatchGatewayController = ReturnType<typeof createWatchGatewayController>

export type { WatchThreadTarget } from './watch-thread-target'
export type { WatchSnapshotChat, WatchSnapshotTerminal } from './watch-snapshot'
