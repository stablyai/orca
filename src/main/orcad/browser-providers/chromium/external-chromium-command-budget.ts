import { BrowserError } from '../../../browser/browser-error'
import type { PageInputSession } from './external-chromium-page-input'

export type ExternalChromiumCommandBudgetOptions = {
  timeoutMs?: number
  signal?: AbortSignal
}

/** Runs one helper operation within an aggregate deadline, aborting its signal on expiry. */
export async function runExternalChromiumWithinBudget<T>(
  deadline: number,
  operation: string,
  task: (options: { timeoutMs: number; signal: AbortSignal }) => Promise<T>
): Promise<T> {
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    throw new BrowserError('browser_timeout', `${operation} timed out.`)
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = task({ timeoutMs: remainingMs, signal: controller.signal })
  pending.catch(() => undefined)
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new BrowserError('browser_timeout', `${operation} timed out.`))
        }, remainingMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

async function verifyAndRunWithinBudget<T>(
  options: ExternalChromiumCommandBudgetOptions | undefined,
  verify: (options?: ExternalChromiumCommandBudgetOptions) => Promise<void>,
  run: (nextTimeoutMs: number | undefined) => Promise<T>
): Promise<T> {
  options?.signal?.throwIfAborted()
  if (options?.timeoutMs !== undefined && options.timeoutMs <= 0) {
    throw new BrowserError('browser_timeout', 'Browser command timed out.')
  }
  const deadline = options?.timeoutMs !== undefined ? Date.now() + options.timeoutMs : undefined
  await verify(
    options?.timeoutMs !== undefined || options?.signal !== undefined
      ? { timeoutMs: options.timeoutMs, signal: options.signal }
      : undefined
  )
  options?.signal?.throwIfAborted()
  if (deadline === undefined) {
    return run(undefined)
  }
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    throw new BrowserError('browser_timeout', 'Browser command timed out.')
  }
  return run(remaining)
}

/** Wraps a session so every helper run rechecks expected URL within any caller timeout/abort budget. */
export function createRecheckingPageSession(
  session: PageInputSession,
  verify: (options?: ExternalChromiumCommandBudgetOptions) => Promise<void>
): PageInputSession {
  return {
    run: (command, options) =>
      verifyAndRunWithinBudget(options, verify, (timeoutMs) =>
        session.run(command, timeoutMs !== undefined ? { ...options, timeoutMs } : options)
      ),
    runSteps: (commands, options) =>
      verifyAndRunWithinBudget(options, verify, (timeoutMs) =>
        session.runSteps(commands, timeoutMs !== undefined ? { ...options, timeoutMs } : options)
      )
  }
}
