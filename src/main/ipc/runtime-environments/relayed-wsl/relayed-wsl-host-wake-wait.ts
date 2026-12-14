import type { RelayedWslHostTarget } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  RELAYED_WSL_HOST_STILL_STARTING_ERROR_CODE,
  RELAYED_WSL_WAKE_BUDGET_MS
} from '../../../../shared/remote-runtime/relay/relayed-wsl-wake-budget'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { isRelayedWslHostListedIdle } from './relayed-wsl-host-idle-marks'

/** A call's budgets: a person's call to a host its machine listed idle waits through the wake. */
export function relayedWslHostCallBudgets(
  target: RelayedWslHostTarget,
  call: { wake?: boolean; background?: boolean; timeoutMs: number; responseTimeoutMs?: number }
): { wakeWait: boolean; timeoutMs: number; responseTimeoutMs?: number } {
  const wakeWait =
    call.wake === true && call.background !== true && isRelayedWslHostListedIdle(target)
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

/** A person's call that outlasted the wake budget is answered in words, never a bare timeout. */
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
      code: RELAYED_WSL_HOST_STILL_STARTING_ERROR_CODE,
      message: translate(
        'relayedWsl.errors.stillStarting',
        'The WSL host on {{machine}} is still starting. Try again in a moment.',
        { machine: machine.name }
      )
    }
  }
}
