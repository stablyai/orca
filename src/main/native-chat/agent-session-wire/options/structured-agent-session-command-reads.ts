import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from './at-rest-command-catalog'

const LIVE_COMMANDS_REFRESH_BUDGET_MS = 3_000

function sameCommandScope(before: AgentSessionRecord, after: AgentSessionRecord): boolean {
  return (
    before.provider === after.provider &&
    before.launchDirectory === after.launchDirectory &&
    before.location.workspaceId === after.location.workspaceId &&
    before.location.executionHostId === after.location.executionHostId &&
    before.location.wslDistro === after.location.wslDistro &&
    JSON.stringify(before.accountHome) === JSON.stringify(after.accountHome) &&
    JSON.stringify(before.launchedAccount ?? null) === JSON.stringify(after.launchedAccount ?? null)
  )
}

export function watchCommandInvalidations(
  adapter: Pick<
    StructuredAgentSessionHostDeps['adapter'],
    'atRestCommands' | 'onCommandsInvalidated'
  >,
  store: () => StructuredAgentSessionHostDeps['store'],
  republish: (retired?: (sessionId: string) => boolean) => void
): () => void {
  const stopAtRest =
    adapter.atRestCommands?.onChange((change) =>
      republish(
        change
          ? (id) => {
              const r = store().getRecord(id)
              return r != null && change.retired(r)
            }
          : undefined
      )
    ) ?? (() => undefined)
  const stopLive =
    adapter.onCommandsInvalidated?.((sessionId) => republish((id) => id === sessionId)) ??
    (() => undefined)
  return () => {
    stopAtRest()
    stopLive()
  }
}

export function createStructuredAgentSessionCommandReads(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'adapter' | 'store'>,
  onRefreshSettled?: (sessionId: string) => void
) {
  function read(sessionId: string, commandsOnRequest = false) {
    const { adapter, store } = deps()
    const live = adapter.readCommands?.(sessionId)
    if (live !== undefined) {
      return live
    }
    const record = store.getRecord(sessionId)
    return record
      ? commandsOnRequest
        ? adapter.atRestCommands?.snapshot?.(record).commands
        : adapter.atRestCommands?.read(record)
      : undefined
  }

  /** One-shot menu readers do not receive later scan updates. */
  async function settled(sessionId: string, commandsOnRequest = false) {
    const { adapter, store } = deps()
    const live = adapter.readCommands?.(sessionId)
    const livePending = adapter.commandsPending?.(sessionId) === true
    let record = store.getRecord(sessionId)
    if (live !== undefined || livePending || !record) {
      let timedOut = false
      if ((live !== undefined || livePending) && adapter.refreshCommands) {
        const refreshPromise = adapter.refreshCommands(sessionId, { commandsOnRequest })
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          timedOut = await Promise.race([
            refreshPromise.then(() => false),
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(true), LIVE_COMMANDS_REFRESH_BUDGET_MS)
            })
          ])
        } finally {
          clearTimeout(timer)
        }
        if (timedOut && commandsOnRequest && onRefreshSettled) {
          void refreshPromise.then(
            () => {
              if (deps().adapter.commandsPending?.(sessionId) !== true) {
                onRefreshSettled(sessionId)
              }
            },
            () => undefined
          )
        }
      }
      // Re-read live owner and record after awaiting so closed/replaced sessions use current scope.
      const current = adapter.readCommands?.(sessionId)
      record = store.getRecord(sessionId)
      if (current !== undefined || !record) {
        const liveNowPending = adapter.commandsPending?.(sessionId) === true
        const stillPending = current !== undefined ? timedOut || liveNowPending : liveNowPending
        return {
          commands: current,
          ...(commandsOnRequest ? { commandsPending: stillPending } : {})
        }
      }
    }
    const commands = adapter.atRestCommands?.settled
      ? await adapter.atRestCommands.settled(
          record,
          AT_REST_COMMANDS_READ_BUDGET_MS,
          commandsOnRequest
        )
      : adapter.atRestCommands?.read(record)
    const current = adapter.readCommands?.(sessionId)
    const latestRecord = store.getRecord(sessionId)
    const pendingAfterFallback = adapter.commandsPending?.(sessionId) === true
    if (current === undefined && (!latestRecord || !sameCommandScope(record, latestRecord))) {
      return {
        commands: undefined,
        ...(commandsOnRequest
          ? { commandsPending: Boolean(latestRecord) || pendingAfterFallback }
          : {})
      }
    }
    const snapshot = commandsOnRequest
      ? adapter.atRestCommands?.snapshot?.(latestRecord ?? record)
      : undefined
    if (current === undefined && snapshot?.retryableFailure) {
      throw new Error('Command discovery unavailable')
    }
    return {
      commands: current ?? (snapshot ? snapshot.commands : commands),
      ...(commandsOnRequest
        ? {
            commandsPending:
              current === undefined
                ? (snapshot?.commandsPending ?? false) || pendingAfterFallback
                : pendingAfterFallback
          }
        : {})
    }
  }

  return { read, settled }
}
