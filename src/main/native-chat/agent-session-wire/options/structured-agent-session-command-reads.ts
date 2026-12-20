import { hasConnectingMcpSkill } from '../../../../shared/agent-session/requests/agent-session-command-menu-query'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from './at-rest-command-catalog'

const LIVE_COMMANDS_REFRESH_BUDGET_MS = 3_000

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
    const record = store.getRecord(sessionId)
    if (live !== undefined || !record) {
      let refreshSettled = true
      if (live !== undefined && adapter.refreshCommands) {
        let timer: ReturnType<typeof setTimeout> | undefined
        refreshSettled = false
        const task = Promise.resolve()
          .then(() => adapter.refreshCommands!(sessionId))
          .then(
            () => {
              refreshSettled = true
            },
            () => {
              refreshSettled = true
            }
          )
        await Promise.race([
          task,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, LIVE_COMMANDS_REFRESH_BUDGET_MS)
          })
        ])
        clearTimeout(timer)
      }
      const commands = adapter.readCommands?.(sessionId) ?? live
      return {
        commands,
        ...(commandsOnRequest
          ? { commandsPending: !refreshSettled || hasConnectingMcpSkill(commands) }
          : {})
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
    return {
      commands: current ?? (snapshot ? snapshot.commands : commands),
      ...(commandsOnRequest
        ? {
            commandsPending: current === undefined && (snapshot?.commandsPending ?? false)
          }
        : {})
    }
  }

  return { read, settled }
}
