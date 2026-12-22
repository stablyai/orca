import { setImmediate } from 'node:timers/promises'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  extractBatchSteps,
  resolveBatchOutcomeTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// A failed typed enable must not roll back a raw rule that was already in this helper.
export async function recordRawRoutes(
  command: readonly string[],
  result: unknown,
  installed: Set<string>,
  pending?: Set<string>,
  firstStep = 0
): Promise<void> {
  function note([verb, action, operand]: readonly string[]): void {
    if (verb !== 'network') {
      return
    }
    const pattern = operand?.toWellFormed()
    if (action === 'route' && pattern) {
      pending?.delete(pattern)
      installed.add(pattern)
    } else if (action === 'unroute') {
      if (pattern === undefined) {
        installed.clear()
        pending?.clear()
      } else {
        pending?.delete(pattern)
        installed.delete(pattern)
      }
    }
  }
  if (command[0] !== 'batch' || !Array.isArray(result)) {
    note(command)
    return
  }
  let batch: ReturnType<typeof extractBatchSteps> | undefined
  for (const [index, step] of result.entries()) {
    if (index && index % 1024 === 0) {
      await setImmediate()
    }
    if (
      index < firstStep ||
      !isRecord(step) ||
      step.success !== true ||
      !isRecord(step.result) ||
      (typeof step.result.unrouted !== 'string' && typeof step.result.routed !== 'string')
    ) {
      continue
    }
    if (!Array.isArray(step.command)) {
      batch ??= extractBatchSteps(command)
    }
    note(resolveBatchOutcomeTokens(step, index, batch?.rawSteps ?? [], batch?.nonEmptySteps ?? []))
  }
}
