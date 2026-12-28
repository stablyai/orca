import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type * as pty from 'node-pty'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { resolveHiddenProbeCwdAsync } from '../../../lib/hidden-probe-cwd'
import { qoderUserConfigDir } from '../../../qoder/qoder-config-dir'
import { readQoderAuthStatus } from './qoder-auth-status'
import { resolveQoderCli, type ResolvedQoderCli } from './qoder-cli-command'
import {
  buildQoderRateLimits,
  parseQoderUsageText,
  stripQoderTerminalOutput
} from './qoder-usage-parser'

const QODER_PTY_PROBE_TIMEOUT_MS = 15_000
const QODER_USAGE_ENTER_DELAY_MS = 150
const QODER_USAGE_FLUSH_SETTLE_MS = 350
const QODER_MAX_BUFFER_CHARS = 256 * 1024

let probeChain: Promise<void> = Promise.resolve()

function enqueueProbe<T>(operation: () => Promise<T>): Promise<T> {
  const next = probeChain.then(operation, operation)
  probeChain = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

export type FetchQoderRateLimitsOptions = {
  signal?: AbortSignal
  now?: () => number
}

function makeFailure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  updatedAt: number
): ProviderRateLimits {
  return {
    provider: 'qoder',
    session: null,
    weekly: null,
    updatedAt,
    error,
    status,
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind
    }
  }
}

function toStringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }
  return result
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function probeQoderUsageViaPty(cli: ResolvedQoderCli, signal?: AbortSignal): Promise<string> {
  const nodePty: typeof pty = await import('node-pty')
  const existingConfigDir = qoderUserConfigDir(cli.env, homedir(), '.qoder')
  const cwd = (await isDirectory(existingConfigDir))
    ? existingConfigDir
    : await resolveHiddenProbeCwdAsync()
  const env = toStringEnv({
    ...cli.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor'
  })

  return new Promise<string>((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new Error('Qoder usage probe aborted.'))
      return
    }
    let settled = false
    let output = ''
    let trustAnswered = false
    let usageSent = false
    let enterTimer: ReturnType<typeof setTimeout> | null = null
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    let proc: pty.IPty | null = null

    const cleanup = (): void => {
      clearTimeout(timeoutTimer)
      if (enterTimer) {
        clearTimeout(enterTimer)
        enterTimer = null
      }
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
      signal?.removeEventListener('abort', onAbort)
      if (proc) {
        try {
          proc.kill()
        } catch {
          // Process already exited.
        }
        proc = null
      }
    }

    const finish = (error: Error | null): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      if (error) {
        rejectPromise(error)
      } else {
        resolvePromise(output)
      }
    }

    const onAbort = (): void => {
      finish(new Error('Qoder usage probe aborted.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timeoutTimer = setTimeout(() => {
      finish(new Error('Qoder CLI did not render /usage in time.'))
    }, QODER_PTY_PROBE_TIMEOUT_MS)

    try {
      proc = nodePty.spawn(cli.program, ['--strict-mcp-config', '--setting-sources', 'user'], {
        name: 'xterm-256color',
        cols: 140,
        rows: 40,
        cwd,
        env
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
      return
    }

    proc.onData((chunk) => {
      if (settled) {
        return
      }
      output += chunk
      if (output.length > QODER_MAX_BUFFER_CHARS) {
        output = output.slice(-QODER_MAX_BUFFER_CHARS)
      }
      const clean = stripQoderTerminalOutput(output)
      const compact = clean.replace(/\s+/g, '')

      if (!trustAnswered && /Trustfolder/i.test(compact)) {
        trustAnswered = true
        proc?.write('\r')
        return
      }
      if (!usageSent && (/forshortcuts/i.test(compact) || /Typeyourmessage/i.test(compact))) {
        usageSent = true
        proc?.write('/usage')
        enterTimer = setTimeout(() => {
          proc?.write('\r')
        }, QODER_USAGE_ENTER_DELAY_MS)
        return
      }
      if (usageSent && parseQoderUsageText(clean) && !settleTimer) {
        // Allow the remaining lines of the usage frame to flush before terminating.
        const hasFooter = /TotalDuration|Escback/i.test(compact)
        settleTimer = setTimeout(() => finish(null), hasFooter ? 120 : QODER_USAGE_FLUSH_SETTLE_MS)
      }
    })

    proc.onExit(() => {
      if (!settled) {
        if (parseQoderUsageText(output)) {
          finish(null)
        } else {
          finish(new Error('Qoder CLI exited before showing usage.'))
        }
      }
    })
  })
}

export async function fetchQoderRateLimits(
  options: FetchQoderRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  const cancelled = (): ProviderRateLimits =>
    makeFailure('error', 'usage-unavailable', 'Qoder usage refresh was cancelled.', now())

  if (options.signal?.aborted) {
    return cancelled()
  }

  return enqueueProbe(async () => {
    if (options.signal?.aborted) {
      return cancelled()
    }
    const cli = await resolveQoderCli()
    if (options.signal?.aborted) {
      return cancelled()
    }
    if (!cli) {
      return makeFailure(
        'unavailable',
        'cli-unavailable',
        'Qoder usage is unavailable. The Qoder CLI (`qodercli`) was not found on this machine.',
        now()
      )
    }

    const auth = await readQoderAuthStatus({ cli, signal: options.signal })
    if (options.signal?.aborted) {
      return cancelled()
    }
    if (auth.error) {
      return makeFailure('error', auth.failureKind ?? 'usage-unavailable', auth.error, now())
    }
    if (!auth.loggedIn) {
      return makeFailure(
        'unavailable',
        'missing-credentials',
        'Sign in with `qodercli login` to view Qoder usage.',
        now()
      )
    }

    try {
      const raw = await probeQoderUsageViaPty(cli, options.signal)
      if (options.signal?.aborted) {
        return cancelled()
      }
      const parsed = parseQoderUsageText(raw)
      if (!parsed) {
        return makeFailure(
          'error',
          'parse',
          'Qoder CLI did not return recognizable usage statistics.',
          now()
        )
      }
      return buildQoderRateLimits(parsed, now())
    } catch (error) {
      if (options.signal?.aborted) {
        return cancelled()
      }
      return makeFailure(
        'error',
        'usage-unavailable',
        error instanceof Error ? error.message : 'Could not fetch Qoder usage.',
        now()
      )
    }
  })
}
