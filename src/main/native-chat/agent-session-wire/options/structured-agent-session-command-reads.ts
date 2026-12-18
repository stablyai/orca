import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from './at-rest-command-catalog'

const LIVE_COMMANDS_REFRESH_BUDGET_MS = 3_000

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
  deps: () => Pick<StructuredAgentSessionHostDeps, 'adapter' | 'store'>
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
    const record = store.getRecord(sessionId)
    if (live !== undefined || livePending || !record) {
      let timedOut = false
      if ((live !== undefined || livePending) && adapter.refreshCommands) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          timedOut = await Promise.race([
            adapter.refreshCommands(sessionId, { commandsOnRequest }).then(() => false),
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(true), LIVE_COMMANDS_REFRESH_BUDGET_MS)
            })
          ])
        } finally {
          clearTimeout(timer)
        }
      }
      // Re-read the current live owner after awaiting so a closed or replaced session never leaks prior rows.
      const current = adapter.readCommands?.(sessionId)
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
    const snapshot = commandsOnRequest ? adapter.atRestCommands?.snapshot?.(record) : undefined
    if (current === undefined && snapshot?.retryableFailure) {
      throw new Error('Command discovery unavailable')
    }
    const pendingAfterFallback = adapter.commandsPending?.(sessionId) === true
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
