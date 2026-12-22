import { setImmediate } from 'node:timers/promises'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

export function agentBrowserOfflineCommand(state: unknown, offline = false): string[] {
  return ['set', 'offline', String(state ?? (offline ? 'off' : 'on'))]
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
