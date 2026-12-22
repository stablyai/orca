import { setImmediate } from 'node:timers/promises'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { BrowserError } from '../../browser-error'
import {
  BATCH_OPTIONS,
  extractBatchSteps,
  parseBatchStepTokens,
  resolveBatchOutcomeTokens
} from '../observation/agent-browser-passthrough-frame-scope'
import { assertAgentBrowserOperands } from './agent-browser-operands'

export async function interceptPatterns(patterns: unknown): Promise<string[]> {
  const routes: string[] = Array.isArray(patterns) && patterns.length ? patterns : ['**/*']
  // Validate all operands before the first route is installed.
  for (let i = 0; i < routes.length; i += 1024) {
    if (i) {
      await setImmediate()
    }
    assertAgentBrowserOperands('Intercept patterns', routes.slice(i, i + 1024))
  }
  return routes
}

// Bound the helper's input without launching a new process per glob.
const ROUTES_PER_BATCH = 128

export async function routeInterceptPatterns(
  patterns: Iterable<string>,
  run: (commands: string[][]) => Promise<unknown>,
  commandError: (message: string) => Error,
  onRouted?: (pattern: string) => void,
  installed?: ReadonlySet<string>
): Promise<void> {
  const batch: string[] = []
  const flush = async (): Promise<void> => {
    const steps = await run(batch.map((pattern) => ['network', 'route', pattern]))
    for (const [index, pattern] of batch.entries()) {
      const step: unknown = Array.isArray(steps) ? steps[index] : undefined
      if (!isRecord(step) || step.success !== true) {
        throw commandError(
          isRecord(step) && typeof step.error === 'string'
            ? step.error
            : 'Could not route request pattern.'
        )
      }
      onRouted?.(pattern)
    }
    batch.length = 0
  }
  let skipped = 0
  for (const pattern of patterns) {
    if (installed?.has(pattern)) {
      if (++skipped % 1024 === 0) {
        await setImmediate()
      }
      continue
    }
    batch.push(pattern)
    if (batch.length === ROUTES_PER_BATCH) {
      await flush()
    }
  }
  if (batch.length) {
    await flush()
  }
}

// Inspection and cleanup must still work if a saved route can no longer be installed.
export async function isInterceptRecovery(args: readonly string[]): Promise<boolean> {
  const isRecoveryStep = (tokens: readonly string[]) =>
    tokens[0] === 'console' ||
    tokens[0] === 'errors' ||
    (tokens[0] === 'network' && (tokens[1] === 'requests' || tokens[1] === 'unroute'))
  if (args[0] !== 'batch') {
    return isRecoveryStep(args)
  }
  for (let i = 1; i < args.length; i++) {
    if (i % 1024 === 0) {
      await setImmediate()
    }
    const step = args[i] ?? ''
    if (BATCH_OPTIONS.has(step)) {
      continue
    }
    const tokens = parseBatchStepTokens(step)
    if (tokens.length && !isRecoveryStep(tokens)) {
      return false
    }
  }
  return true
}

// A later successful enable defines the scope to restore after guest replacement.
export async function retainInterceptPatterns(
  enabled: Set<string>,
  active: Set<string>,
  keep: ReadonlySet<string> | undefined,
  assertCurrent: () => void
): Promise<void> {
  if (!keep || keep.size === enabled.size) {
    return
  }
  if (!keep.size) {
    enabled.clear()
    active.clear()
    return
  }
  let checked = 0
  for (const pattern of enabled) {
    if (++checked % 1024 === 0) {
      await setImmediate()
      assertCurrent()
    }
    if (!keep.has(pattern)) {
      enabled.delete(pattern)
      active.delete(pattern)
    }
  }
}

export async function forgetUnroutedPatterns(
  args: readonly string[],
  result: unknown,
  enabled: Set<string>,
  active: Set<string>,
  assertCurrent: () => void
): Promise<void> {
  const forget = (pattern: string): void => {
    enabled.delete(pattern)
    active.delete(pattern)
  }
  const reinstalled = new Set<string>()
  if (args[0] === 'network' && args[1] === 'unroute') {
    if (args[2] === undefined) {
      return retainInterceptPatterns(enabled, active, reinstalled, assertCurrent)
    }
    forget(args[2])
  } else if (args[0] === 'batch' && Array.isArray(result)) {
    // Read backwards so a later plain route protects its earlier unroute in the same batch.
    let batch: ReturnType<typeof extractBatchSteps> | undefined
    for (let i = result.length - 1; i >= 0 && enabled.size; i--) {
      if ((result.length - i) % 1024 === 0) {
        await setImmediate()
        assertCurrent()
      }
      const step: unknown = result[i]
      if (
        !isRecord(step) ||
        step.success !== true ||
        !isRecord(step.result) ||
        (typeof step.result.unrouted !== 'string' && typeof step.result.routed !== 'string')
      ) {
        continue
      }
      // The helper reports "all" for both a literal pattern and an unqualified unroute.
      if (!Array.isArray(step.command)) {
        batch ??= extractBatchSteps(args)
      }
      const command = resolveBatchOutcomeTokens(
        step,
        i,
        batch?.rawSteps ?? [],
        batch?.nonEmptySteps ?? []
      )
      const [verb, action, pattern] = command
      if (verb !== 'network') {
        continue
      }
      if (action === 'route' && command.length === 3 && pattern && enabled.has(pattern)) {
        reinstalled.add(pattern)
      } else if (action === 'unroute') {
        if (pattern === undefined) {
          return retainInterceptPatterns(enabled, active, reinstalled, assertCurrent)
        }
        if (!reinstalled.has(pattern)) {
          forget(pattern)
        }
      }
    }
  }
}

export async function toInterceptList(output: unknown): Promise<{ requests: unknown[] }> {
  if (!isRecord(output) || !Array.isArray(output.requests)) {
    throw new BrowserError('browser_error', 'Expected a list of browser requests.')
  }
  // The helper reply is private to this command. Avoid copying a large log and its headers.
  const requests: unknown[] = output.requests
  for (const [index, request] of requests.entries()) {
    if (index > 0 && index % 1024 === 0) {
      await setImmediate()
    }
    if (request && typeof request === 'object' && 'requestId' in request && !('id' in request)) {
      Object.assign(request, { id: request.requestId })
    }
  }
  return { requests }
}
