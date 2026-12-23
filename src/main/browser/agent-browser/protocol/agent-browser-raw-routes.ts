import { setImmediate } from 'node:timers/promises'
import { unconfirmedBatchStep } from './agent-browser-batch-command'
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
  const owed = new Set<string>()
  if (command[0] === 'batch' && pending?.size) {
    for (const pattern of pending) {
      owed.add(pattern)
      if (owed.size % 1024 === 0) {
        await setImmediate()
      }
    }
  }
  function note([verb, action, operand]: readonly string[], uncertain = false): void {
    if (verb !== 'network') {
      return
    }
    const pattern = operand?.toWellFormed()
    if (uncertain && action === 'route') {
      if (pattern && owed.has(pattern)) {
        pending?.add(pattern)
      }
    } else if (action === 'route' && pattern) {
      owed.delete(pattern)
      pending?.delete(pattern)
      installed.add(pattern)
    } else if (action === 'unroute') {
      const cleared = uncertain ? undefined : pending
      if (pattern === undefined) {
        installed.clear()
        cleared?.clear()
      } else {
        cleared?.delete(pattern)
        installed.delete(pattern)
      }
    }
  }
  if (command[0] !== 'batch' || !Array.isArray(result)) {
    note(command)
    return
  }
  const readRoute = batchRouteReader(command)
  for (const [index, step] of result.entries()) {
    if (index && index % 1024 === 0) {
      await setImmediate()
    }
    const route = index < firstStep ? undefined : readRoute(step, index)
    if (route) {
      note(route.command, route.uncertain)
    }
  }
}

export function batchRouteReader(
  args: readonly string[]
): (step: unknown, index: number) => { command: string[]; uncertain: boolean } | undefined {
  let batch: ReturnType<typeof extractBatchSteps> | undefined
  return (step, index) => {
    if (!isRecord(step)) {
      return
    }
    const uncertain = unconfirmedBatchStep(step)
    if (
      !uncertain &&
      (step.success !== true ||
        !isRecord(step.result) ||
        (typeof step.result.unrouted !== 'string' && typeof step.result.routed !== 'string'))
    ) {
      return
    }
    // The helper reports "all" for both a literal pattern and an unqualified unroute.
    if (!Array.isArray(step.command)) {
      batch ??= extractBatchSteps(args)
    }
    const command = resolveBatchOutcomeTokens(
      step,
      index,
      batch?.rawSteps ?? [],
      batch?.nonEmptySteps ?? []
    )
    return { command, uncertain }
  }
}
