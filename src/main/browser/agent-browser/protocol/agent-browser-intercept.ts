import { setImmediate } from 'node:timers/promises'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { BrowserError } from '../../browser-error'
import {
  BATCH_OPTIONS,
  hasMetaExitFlag,
  parseBatchStepTokens
} from '../observation/agent-browser-passthrough-frame-scope'
import { rawRoutePattern, type InstalledRoutes } from './agent-browser-raw-routes'
import { unconfirmedBatchStep } from './agent-browser-offline'
import { assertAgentBrowserOperands } from './agent-browser-operands'

export async function interceptPatterns(
  patterns: unknown,
  installed?: InstalledRoutes
): Promise<{ patterns: string[]; unique: Set<string> }> {
  const routes: string[] = Array.isArray(patterns) && patterns.length ? patterns : ['**/*']
  const unique = new Set<string>()
  for (let i = 0; i < routes.length; i += 1024) {
    if (i) {
      await setImmediate()
    }
    const chunk = routes.slice(i, i + 1024)
    assertAgentBrowserOperands('Intercept patterns', chunk)
    for (const pattern of chunk) {
      if (!pattern.isWellFormed()) {
        throw new BrowserError('invalid_argument', 'Intercept patterns must be valid Unicode.')
      }
      installed?.confirmed(pattern)
      unique.add(pattern)
    }
  }
  return { patterns: routes, unique }
}

const ROUTES_PER_BATCH = 128

export async function applyInterceptPatterns(
  action: 'route' | 'unroute',
  patterns: Iterable<string>,
  run: (commands: string[][]) => Promise<unknown>,
  commandError: (message: string) => Error,
  onConfirmed?: (pattern: string) => void,
  skip?: (pattern: string) => boolean,
  unconfirmed?: (patterns: string[]) => void
): Promise<void> {
  const batch: string[] = []
  const flush = async (): Promise<void> => {
    // Synchronous admission failures cannot change the helper's routes.
    const pending = run(batch.map((pattern) => ['network', action, pattern]))
    const steps = await pending.catch((error) => {
      unconfirmed?.(batch)
      throw error
    })
    for (const [index, pattern] of batch.entries()) {
      const entry: unknown = Array.isArray(steps) ? steps[index] : null
      const step = isPlainRecord(entry) ? entry : null
      if (step?.success !== true) {
        if (step?.success !== false) {
          unconfirmed?.(batch.slice(index))
        } else if (unconfirmedBatchStep(step)) {
          unconfirmed?.([pattern])
        }
        throw commandError(
          typeof step?.error === 'string' ? step.error : `Could not ${action} request pattern.`
        )
      }
      onConfirmed?.(pattern)
    }
    batch.length = 0
  }
  let skipped = 0
  for (const pattern of patterns) {
    if (skip?.(pattern)) {
      if (action === 'route') {
        onConfirmed?.(pattern)
      }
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
  return batch.length ? flush() : undefined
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

// Keep saved routes for replay without removing a raw route that might have landed.
export async function markLostRoutes(
  args: readonly string[],
  raw: InstalledRoutes,
  active?: Set<string>,
  pending?: Set<string>
): Promise<void> {
  if (hasMetaExitFlag(args)) {
    return
  }
  await visitSteps(args, (tokens) => {
    const [verb, action] = tokens
    const pattern = verb === 'network' ? rawRoutePattern(tokens) : undefined
    if (verb === 'network' && action === 'unroute') {
      raw.invalidate(pattern, active)
    } else if (action === 'route' && pattern) {
      raw.uncertain(pattern, pending)
    }
    return true
  })
}

export async function toInterceptList(output: unknown): Promise<{ requests: unknown[] }> {
  if (!isPlainRecord(output) || !Array.isArray(output.requests)) {
    throw new BrowserError('browser_error', 'Expected a list of browser requests.')
  }
  // The helper reply is private to this command. Avoid copying a large log and its headers.
  const requests: unknown[] = output.requests
  for (const [index, request] of requests.entries()) {
    if (index > 0 && index % 1024 === 0) {
      await setImmediate()
    }
    if (isPlainRecord(request) && 'requestId' in request && !('id' in request)) {
      Object.assign(request, { id: request.requestId })
    }
  }
  return { requests }
}
