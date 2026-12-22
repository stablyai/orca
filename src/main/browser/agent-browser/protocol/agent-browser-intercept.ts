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

export async function interceptPatterns(
  patterns: unknown
): Promise<{ patterns: string[]; unique: Set<string> }> {
  const routes: string[] = Array.isArray(patterns) && patterns.length ? patterns : ['**/*']
  const unique = new Set<string>()
  // Validate all operands before the first route is installed.
  for (let i = 0; i < routes.length; i += 1024) {
    if (i) {
      await setImmediate()
    }
    const chunk = routes.slice(i, i + 1024)
    assertAgentBrowserOperands('Intercept patterns', chunk)
    for (const pattern of chunk) {
      unique.add(pattern)
    }
  }
  return { patterns: routes, unique }
}

// Bound the helper's input without launching a new process per glob.
const ROUTES_PER_BATCH = 128

export async function applyInterceptPatterns(
  action: 'route' | 'unroute',
  patterns: Iterable<string>,
  run: (commands: string[][]) => Promise<unknown>,
  commandError: (message: string) => Error,
  onConfirmed?: (pattern: string) => void,
  installed?: ReadonlySet<string>
): Promise<void> {
  const batch: string[] = []
  const flush = async (): Promise<void> => {
    const steps = await run(batch.map((pattern) => ['network', action, pattern]))
    for (const [index, pattern] of batch.entries()) {
      const step: unknown = Array.isArray(steps) ? steps[index] : undefined
      if (!isRecord(step) || step.success !== true) {
        throw commandError(
          isRecord(step) && typeof step.error === 'string'
            ? step.error
            : `Could not ${action} request pattern.`
        )
      }
      onConfirmed?.(pattern)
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

async function visitSteps(
  args: readonly string[],
  visit: (tokens: readonly string[]) => boolean
): Promise<boolean> {
  if (args[0] !== 'batch') {
    return visit(args)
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
    if (tokens.length && !visit(tokens)) {
      return false
    }
  }
  return true
}

// Inspection and route repair must still work if a saved route can no longer be installed.
export function isInterceptRecovery(args: readonly string[]): Promise<boolean> {
  return visitSteps(
    args,
    (tokens) =>
      tokens[0] === 'console' ||
      tokens[0] === 'errors' ||
      tokens[0] === 'snapshot' ||
      tokens[0] === 'screenshot' ||
      tokens[0] === 'get' ||
      tokens[0] === 'is' ||
      (tokens[0] === 'network' &&
        (['requests', 'request', 'route', 'unroute'].includes(tokens[1]) ||
          (tokens[1] === 'har' && tokens[2] === 'stop')))
  )
}

// A lost reply can hide a successful unroute. Keep the saved patterns for replay.
export async function forgetUnconfirmedUnroutes(
  args: readonly string[],
  active: Set<string>
): Promise<void> {
  if (!active.size) {
    return
  }
  await visitSteps(args, ([verb, action, pattern]) => {
    if (verb === 'network' && action === 'unroute') {
      if (pattern === undefined) {
        active.clear()
      } else {
        active.delete(pattern)
      }
    }
    return active.size > 0
  })
}

export async function updateRoutesFromExec(
  args: readonly string[],
  result: unknown,
  enabled: Set<string>,
  active: Set<string>,
  assertCurrent: () => void
): Promise<{ enabled: Set<string>; active?: Set<string> } | undefined> {
  assertCurrent()
  if (args.length === 3 && args[0] === 'network' && args[1] === 'route' && enabled.has(args[2])) {
    active.add(args[2])
    return
  }
  let cleared = false
  const removed = new Set<string>()
  const reinstalled = new Set<string>()
  if (args[0] === 'network' && args[1] === 'unroute') {
    if (args[2] === undefined) {
      return { enabled: reinstalled }
    }
    removed.add(args[2])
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
      if (verb !== 'network' || removed.has(pattern)) {
        continue
      }
      if (action === 'route' && command.length === 3 && pattern && enabled.has(pattern)) {
        reinstalled.add(pattern)
        active.add(pattern)
      } else if (action === 'unroute') {
        if (pattern === undefined) {
          cleared = true
          break
        }
        if (enabled.has(pattern) && !reinstalled.has(pattern)) {
          removed.add(pattern)
        }
      }
    }
  }
  // Do not yield with a half-pruned page. A guest swap can replay the saved routes at any yield.
  if (!cleared && removed.size <= 1024) {
    for (const pattern of removed) {
      enabled.delete(pattern)
      active.delete(pattern)
    }
    return enabled.size ? undefined : { enabled }
  }
  const keep = new Set<string>()
  const installed = new Set<string>()
  let visited = 0
  for (const pattern of enabled) {
    if (++visited % 1024 === 0) {
      await setImmediate()
      assertCurrent()
    }
    if (!removed.has(pattern) && (!cleared || reinstalled.has(pattern))) {
      keep.add(pattern)
      if (active.has(pattern)) {
        installed.add(pattern)
      }
    }
  }
  return { enabled: keep, active: installed }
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
