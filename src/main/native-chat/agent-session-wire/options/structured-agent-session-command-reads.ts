import { hasConnectingMcpSkill } from '../../../../shared/agent-session/requests/agent-session-command-menu-query'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from './at-rest-command-catalog'

const LIVE_COMMANDS_REFRESH_BUDGET_MS = 3_000

async function refreshLive(
  adapter: StructuredAgentSessionHostDeps['adapter'],
  sessionId: string,
  awaitBudget: boolean
): Promise<boolean> {
  if (!adapter.refreshCommands) {
    return true
  }
  let settled = false
  const task = Promise.resolve()
    .then(() => adapter.refreshCommands!(sessionId))
    .then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
  if (!awaitBudget) {
    return true
  }
  await withTimeout(task, LIVE_COMMANDS_REFRESH_BUDGET_MS, undefined)
  return settled
}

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
    const initialLive = adapter.readCommands?.(sessionId)
    const deadline = performance.now() + AT_REST_COMMANDS_READ_BUDGET_MS
    let refreshSettled = true
    if (adapter.refreshCommands && (pending !== undefined || initialLive !== undefined)) {
      // Adapters with explicit commandsPending (Codex) stay non-blocking on menu requests;
      // adapters without it (Claude) await within the bounded refresh budget.
      refreshSettled = await refreshLive(
        adapter,
        sessionId,
        !commandsOnRequest || pending === undefined
      )
    }
    const live = adapter.readCommands?.(sessionId) ?? initialLive
    const record = store.getRecord(sessionId)
    if (live !== undefined || !record) {
      return {
        commands: live,
        ...(commandsOnRequest
          ? {
              commandsPending:
                adapter.commandsPending?.(sessionId, true) ||
                !refreshSettled ||
                hasConnectingMcpSkill(live)
            }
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
    let current = adapter.readCommands?.(sessionId)
    let lateRefreshSettled = true
    if (current !== undefined && pending === undefined && adapter.refreshCommands) {
      lateRefreshSettled = await refreshLive(
        adapter,
        sessionId,
        !commandsOnRequest || adapter.commandsPending?.(sessionId) === undefined
      )
      current = adapter.readCommands?.(sessionId) ?? current
    }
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
              !lateRefreshSettled ||
              hasConnectingMcpSkill(current) ||
              (current === undefined && (snapshot?.commandsPending ?? false))
          }
        : {})
    }
  }

  return { read, settled }
}
