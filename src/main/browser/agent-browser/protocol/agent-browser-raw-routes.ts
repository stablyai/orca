import { setImmediate } from 'node:timers/promises'
import { BrowserError } from '../../browser-error'
import { unconfirmedBatchStep } from './agent-browser-offline'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  extractBatchSteps,
  resolveBatchOutcomeTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// A lost remove-all makes all previous acknowledgements uncertain without walking the set.
export class InstalledRoutes extends Map<string, number> {
  generation = 1
  complete = false

  confirmed(pattern: string, pending?: Set<string>): boolean {
    const stamp = this.get(pattern)
    if (stamp !== undefined && stamp !== this.generation && !pending?.has(pattern)) {
      throw new BrowserError('browser_error', 'Uncertain route. Run orca intercept disable.')
    }
    return stamp !== undefined
  }

  invalidate(pattern?: string): void {
    if (pattern === undefined) {
      this.generation++
    } else if (this.has(pattern)) {
      this.set(pattern, 0)
    }
  }

  async record(
    command: readonly string[],
    result: unknown,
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
    const steps = readRouteSteps(command, result)
    for (let i = firstStep; i < steps.length; i++) {
      if (i && i % 1024 === 0) {
        await setImmediate()
      }
      const route = steps.at(i)
      if (!route || route.command[0] !== 'network') {
        continue
      }
      const [, action, operand] = route.command
      const pattern = operand?.toWellFormed()
      if (route.uncertain && action === 'route') {
        if (pattern && owed.has(pattern)) {
          pending?.add(pattern)
        } else if (pattern && !this.has(pattern)) {
          this.set(pattern, 0)
        }
      } else if (action === 'route' && pattern) {
        owed.delete(pattern)
        pending?.delete(pattern)
        this.set(pattern, this.generation)
      } else if (action === 'unroute') {
        if (route.uncertain) {
          this.invalidate(pattern)
        } else if (pattern === undefined) {
          this.complete = true
          this.clear()
          pending?.clear()
        } else {
          pending?.delete(pattern)
          this.delete(pattern)
        }
      }
    }
  }
}

type RouteStep = { command: readonly string[]; uncertain: boolean }
export function readRouteSteps(
  args: readonly string[],
  result: unknown
): { length: number; at: (index: number) => RouteStep | undefined } {
  const steps = args[0] === 'batch' && Array.isArray(result) ? result : null
  let batch: ReturnType<typeof extractBatchSteps> | undefined
  const at = (index: number): RouteStep | undefined => {
    if (!steps) {
      return { command: args, uncertain: false }
    }
    const step: unknown = steps[index]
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
  return { length: steps?.length ?? 1, at }
}
