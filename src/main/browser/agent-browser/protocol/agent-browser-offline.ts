import { setImmediate } from 'node:timers/promises'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { BrowserError } from '../../browser-error'
import { parseBatchStepTokens } from '../observation/agent-browser-passthrough-frame-scope'

export type AgentBrowserOfflineState = boolean | 'unknown'

export function agentBrowserOfflineCommand(
  state: unknown,
  offline: AgentBrowserOfflineState = false
): string[] {
  if (state == null && offline === 'unknown') {
    throw new BrowserError(
      'browser_error',
      'Offline mode is unknown after a timeout. Run orca set offline --state on or --state off.'
    )
  }
  return ['set', 'offline', String(state ?? (offline ? 'off' : 'on'))]
}

// A timed-out batch can leave an applied write without an acknowledgement.
export async function timedOutOfflineWrite(
  args: readonly string[],
  error: unknown
): Promise<boolean> {
  if (
    !(error instanceof BrowserError) ||
    (error.code !== 'browser_timeout' && error.message !== 'Browser command timed out')
  ) {
    return false
  }
  const isWrite = (tokens: readonly string[]) => tokens[0] === 'set' && tokens[1] === 'offline'
  if (args[0] !== 'batch') {
    return isWrite(args)
  }
  for (let i = 1; i < args.length; i++) {
    if (i % 1024 === 0) {
      await setImmediate()
    }
    if (isWrite(parseBatchStepTokens(args[i] ?? ''))) {
      return true
    }
  }
  return false
}

// Read the helper's acknowledgement. navigator.onLine also reflects host connectivity.
export async function agentBrowserOfflineChange(
  args: readonly string[],
  result: unknown
): Promise<boolean | undefined> {
  if (args[0] === 'set' && args[1] === 'offline') {
    return isRecord(result) && typeof result.offline === 'boolean' ? result.offline : undefined
  }
  if (args[0] !== 'batch' || !Array.isArray(result)) {
    return undefined
  }
  // Raw exec batches can mix writes with failed steps and omit the command text.
  for (let i = result.length - 1; i >= 0; i--) {
    if ((result.length - i) % 1024 === 0) {
      await setImmediate()
    }
    const step: unknown = result[i]
    if (
      isRecord(step) &&
      step.success === true &&
      isRecord(step.result) &&
      typeof step.result.offline === 'boolean'
    ) {
      return step.result.offline
    }
  }
  return undefined
}
