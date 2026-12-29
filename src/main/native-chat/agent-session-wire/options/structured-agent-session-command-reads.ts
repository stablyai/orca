import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from './at-rest-command-catalog'

const LIVE_COMMANDS_REFRESH_BUDGET_MS = 3_000

export function createStructuredAgentSessionCommandReads(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'adapter' | 'store'>
) {
  function read(sessionId: string, commandsOnRequest = false) {
    const { adapter, store } = deps()
    // Older push-only subscribers never request their own refresh.
    if (!commandsOnRequest && adapter.commandsPending?.(sessionId)) {
      void adapter.refreshCommands?.(sessionId)
    }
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
    const pending = adapter.commandsPending?.(sessionId)
    const deadline = performance.now() + AT_REST_COMMANDS_READ_BUDGET_MS
    if (
      adapter.refreshCommands &&
      (pending !== undefined || adapter.readCommands?.(sessionId) !== undefined)
    ) {
      const refresh = adapter.refreshCommands(sessionId)
      if (!commandsOnRequest) {
        await withTimeout(refresh, LIVE_COMMANDS_REFRESH_BUDGET_MS, undefined)
      }
    }
    const live = adapter.readCommands?.(sessionId)
    const record = store.getRecord(sessionId)
    if (live !== undefined || !record) {
      return {
        commands: live,
        ...(commandsOnRequest
          ? { commandsPending: adapter.commandsPending?.(sessionId, true) ?? false }
          : {})
      }
    }
    const commands = adapter.atRestCommands?.settled
      ? await adapter.atRestCommands.settled(
          record,
          Math.max(0, deadline - performance.now()),
          commandsOnRequest
        )
      : adapter.atRestCommands?.read(record)
    const current = adapter.readCommands?.(sessionId)
    const snapshot = commandsOnRequest ? adapter.atRestCommands?.snapshot?.(record) : undefined
    if (current === undefined && snapshot?.retryableFailure) {
      throw new Error('Command discovery unavailable')
    }
    return {
      commands: current ?? (snapshot ? snapshot.commands : commands),
      ...(commandsOnRequest
        ? {
            commandsPending:
              adapter.commandsPending?.(sessionId, true) ||
              (current === undefined && (snapshot?.commandsPending ?? false))
          }
        : {})
    }
  }

  return { read, settled }
}
