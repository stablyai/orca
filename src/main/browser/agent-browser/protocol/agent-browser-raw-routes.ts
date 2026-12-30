import { setImmediate } from 'node:timers/promises'
import { BrowserError } from '../../browser-error'
import { unconfirmedBatchStep } from './agent-browser-offline'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  extractBatchSteps,
  resolveBatchOutcomeTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// A lost remove-all makes all previous acknowledgements uncertain without walking the set.
export class InstalledRoutes extends Map<string, number> {
  generation = 1
  complete = false

  constructor(private readonly scope: 'tab' | 'all-tabs') {
    super()
  }

  confirmed(pattern: string): boolean {
    const stamp = this.get(pattern)
    if (stamp !== undefined && stamp !== this.generation) {
      const target = this.scope === 'tab' ? 'on this tab' : 'across tabs'
      throw new BrowserError(
        'browser_error',
        `Uncertain route. orca intercept disable clears all rules ${target}.`
      )
    }
    return stamp !== undefined
  }

  invalidate(pattern?: string, active?: Set<string>): void {
    if (pattern === undefined) {
      this.generation++
      active?.clear()
    } else {
      active?.delete(pattern)
      if (this.has(pattern)) {
        this.set(pattern, 0)
      }
    }
  }

  // A new raw registration may own a pattern still marked for automatic rollback.
  uncertain(pattern: string, pending?: Set<string>): void {
    if (pending?.delete(pattern) || !this.has(pattern)) {
      this.set(pattern, 0)
    }
  }

  async record(
    command: readonly string[],
    result: unknown,
    pending?: Set<string>,
    firstStep = 0
  ): Promise<void> {
    const steps = readRouteSteps(command, result)
    for (let i = firstStep; i < steps.length; i++) {
      if (i && i % 1024 === 0) {
        await setImmediate()
      }
      const route = steps.at(i)
      if (!route || route.command[0] !== 'network') {
        continue
      }
      const action = route.command[1]
      const pattern = route.routed ?? rawRoutePattern(route.command)
      if (action === 'route' && pattern) {
        if (route.uncertain) {
          this.uncertain(pattern, pending)
        } else {
          pending?.delete(pattern)
          this.set(pattern, this.generation)
        }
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

// Lost acknowledgements have no routed URL. The helper accepts options before the pattern.
export function rawRoutePattern(command: readonly string[]): string | undefined {
  let index = 2
  if (command[1] === 'route') {
    while (index < command.length) {
      const option = command[index]
      if (option === '--abort') {
        index++
      } else if (
        option === '--body' ||
        option === '--allow-origin' ||
        option === '--resource-type' ||
        option === '--resource-types'
      ) {
        index += 2
      } else {
        break
      }
    }
  }
  return command[index]?.toWellFormed()
}

function routeStep(command: readonly string[], result: unknown, uncertain = false) {
  const data = isPlainRecord(result) ? result : undefined
  const routed = typeof data?.routed === 'string' ? data.routed : undefined
  const reply = command[1] === 'route' ? routed : data?.unrouted
  return { command, routed, uncertain: uncertain || typeof reply !== 'string' }
}

type RouteStep = ReturnType<typeof routeStep>
export function readRouteSteps(
  args: readonly string[],
  result: unknown
): { length: number; at: (index: number) => RouteStep | undefined } {
  const steps = args[0] === 'batch' && Array.isArray(result) ? result : null
  let batch: ReturnType<typeof extractBatchSteps> | undefined
  const at = (index: number): RouteStep | undefined => {
    if (!steps) {
      return routeStep(args, result)
    }
    const step: unknown = steps[index]
    if (!isPlainRecord(step)) {
      return
    }
    const uncertain = unconfirmedBatchStep(step)
    if (!uncertain && step.success !== true) {
      return
    }
    // The helper reports "all" for both a literal pattern and an unqualified unroute.
    if (!Array.isArray(step.command)) {
      batch ??= extractBatchSteps(args)
    }
    const { rawSteps = [], nonEmptySteps = [] } = batch ?? {}
    const command = resolveBatchOutcomeTokens(step, index, rawSteps, nonEmptySteps)
    return routeStep(command, step.result, uncertain)
  }
  return { length: steps?.length ?? 1, at }
}
