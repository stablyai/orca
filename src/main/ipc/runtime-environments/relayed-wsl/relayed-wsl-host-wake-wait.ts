import { RELAYED_WSL_WAKE_BUDGET_MS } from '../../../../shared/remote-runtime/relay/relayed-wsl-wake-budget'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'

/**
 * A call's budgets: a person's call waits through a wake of the host, whatever this desktop last
 * heard of it. Before the machine's first list, or just after it stopped the host idle, nothing
 * here says the host sleeps. Waiting longer wakes nothing: whether a call may wake is its tag (E9).
 */
export function relayedWslHostCallBudgets(call: {
  wake?: boolean
  wakeBudget?: false
  background?: boolean
  timeoutMs: number
  responseTimeoutMs?: number
}): { wakeWait: boolean; timeoutMs: number; responseTimeoutMs?: number } {
  const wakeWait = call.wake === true && call.background !== true && call.wakeBudget !== false
  if (!wakeWait) {
    return { wakeWait, timeoutMs: call.timeoutMs, responseTimeoutMs: call.responseTimeoutMs }
  }
  return {
    wakeWait,
    timeoutMs: Math.max(call.timeoutMs, RELAYED_WSL_WAKE_BUDGET_MS),
    ...(call.responseTimeoutMs !== undefined
      ? { responseTimeoutMs: Math.max(call.responseTimeoutMs, RELAYED_WSL_WAKE_BUDGET_MS) }
      : {})
  }
}

/**
 * A person's call to a host listed idle that outlasted the wake budget: still a `runtime_timeout`,
 * so every caller's recovery (a save that may have landed, a retry) reads it as before, but in
 * words that say the host is starting. Answered rather than thrown so the code survives IPC, whose
 * rejection keeps only the message, and that message is translated. Never for a host that was up.
 */
export function relayedWslHostStillStarting<TResult>(
  error: unknown,
  method: string,
  machine: { name: string }
): RuntimeRpcResponse<TResult> | null {
  if (!(error instanceof RemoteRuntimeClientError) || error.code !== 'runtime_timeout') {
    return null
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return {
    id: method,
    ok: false,
    error: {
      code: error.code,
      message: translate(
        'relayedWsl.errors.stillStarting',
        'The WSL host on {{machine}} is still starting. Try again in a moment.',
        { machine: machine.name }
      ),
      ...(error.data !== undefined ? { data: error.data } : {})
    }
  }
}
