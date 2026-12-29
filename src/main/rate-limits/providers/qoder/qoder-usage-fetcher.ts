import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type * as pty from 'node-pty'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isTooBroadToPreTrust } from '#shared/agent-launch/permissions/workspace-pretrust-scope'
import { resolveHiddenProbeCwdAsync } from '../../../lib/hidden-probe-cwd'
import { terminateWindowsProcessTree } from '../../../pty/process-retirement/windows-process-tree-kill'
import { readQoderAuthStatus } from './qoder-auth-status'
import { resolveQoderCli, type ResolvedQoderCli } from './qoder-cli-command'
import {
  buildQoderRateLimits,
  isQoderUsageFrameComplete,
  parseQoderUsageText,
  stripQoderTerminalOutput
} from './qoder-usage-parser'

const QODER_PTY_PROBE_TIMEOUT_MS = 15_000
const QODER_USAGE_ENTER_DELAY_MS = 150
const QODER_USAGE_FLUSH_SETTLE_MS = 350
const QODER_MAX_BUFFER_CHARS = 256 * 1024
const QODER_TERMINATION_EXIT_WAIT_MS = 1_000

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
  updatedAt: number,
  authProvenance?: string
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
      failureKind,
      ...(authProvenance ? { authProvenance } : {})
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

async function resolvedPathForms(path: string): Promise<string[]> {
  try {
    return [path, resolve(path), await realpath(path)]
  } catch {
    return [path, resolve(path)]
  }
}

/** Reject roots, homes and their ancestors before accepting a persistent Qoder folder-trust prompt. */
async function isSafeQoderProbeFolder(cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const homes = [homedir(), env.HOME, env.USERPROFILE].filter(
    (home): home is string => typeof home === 'string' && home.trim().length > 0
  )
  const [cwdForms, ...homeFormLists] = await Promise.all([
    resolvedPathForms(cwd),
    ...homes.map(resolvedPathForms)
  ])
  const homeForms = homeFormLists.flat()
  return !cwdForms.some((form) => isTooBroadToPreTrust(form, homeForms))
}

async function probeQoderUsageViaPty(cli: ResolvedQoderCli, signal?: AbortSignal): Promise<string> {
  const nodePty: typeof pty = await import('node-pty')
  const cwd = await resolveHiddenProbeCwdAsync()
  const trustSafe = await isSafeQoderProbeFolder(cwd, cli.env)
  if (!trustSafe) {
    throw new Error('Refusing to use an unsafe folder for the Qoder usage probe.')
  }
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
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null
    let enterTimer: ReturnType<typeof setTimeout> | null = null
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    let proc: pty.IPty | null = null
    let exited = false
    let signalExitWaiter: (() => void) | null = null
    let dataSubscription: pty.IDisposable | null = null
    let exitSubscription: pty.IDisposable | null = null

    const clearTimers = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (enterTimer) {
        clearTimeout(enterTimer)
        enterTimer = null
      }
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
      signal?.removeEventListener('abort', onAbort)
    }

    const waitForExit = (timeoutMs: number): Promise<void> => {
      if (exited) {
        return Promise.resolve()
      }
      return new Promise((resolveWait) => {
        let done = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const complete = (): void => {
          if (done) {
            return
          }
          done = true
          if (timer) {
            clearTimeout(timer)
            timer = null
          }
          if (signalExitWaiter === complete) {
            signalExitWaiter = null
          }
          resolveWait()
        }
        signalExitWaiter = complete
        timer = setTimeout(complete, timeoutMs)
      })
    }

    const terminateProc = async (activeProc: pty.IPty): Promise<void> => {
      if (exited) {
        return
      }
      if (process.platform === 'win32') {
        let ended = false
        try {
          ended = await terminateWindowsProcessTree(activeProc.pid, {
            site: 'qoder-usage-probe'
          })
        } catch {
          ended = false
        }
        if (!exited && !ended) {
          try {
            activeProc.kill()
          } catch {
            // Process already exited.
          }
        }
      } else {
        try {
          activeProc.kill()
        } catch {
          // Process already exited.
        }
      }
      await waitForExit(QODER_TERMINATION_EXIT_WAIT_MS)
    }

    const cleanupAndFinish = async (
      activeProc: pty.IPty | null,
      error: Error | null
    ): Promise<void> => {
      try {
        if (activeProc) {
          await terminateProc(activeProc)
        }
      } finally {
        dataSubscription?.dispose()
        exitSubscription?.dispose()
        if (error) {
          rejectPromise(error)
        } else {
          resolvePromise(output)
        }
      }
    }

    const finish = (error: Error | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimers()
      const activeProc = proc
      proc = null
      void cleanupAndFinish(activeProc, error)
    }

    const onAbort = (): void => {
      finish(new Error('Qoder usage probe aborted.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    timeoutTimer = setTimeout(() => {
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

    exitSubscription = proc.onExit(() => {
      exited = true
      signalExitWaiter?.()
      if (settled) {
        return
      }
      if (parseQoderUsageText(output)) {
        finish(null)
      } else {
        finish(new Error('Qoder CLI exited before showing usage.'))
      }
    })

    dataSubscription = proc.onData((chunk) => {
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
        if (!trustSafe) {
          finish(new Error('Refusing to trust an unsafe Qoder probe folder.'))
          return
        }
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
      if (usageSent && !settleTimer && isQoderUsageFrameComplete(clean)) {
        // Wait for the completed /usage frame to flush before terminating the PTY.
        const hasFooter = /TotalDuration|Esc\s*back/i.test(clean)
        settleTimer = setTimeout(() => finish(null), hasFooter ? 120 : QODER_USAGE_FLUSH_SETTLE_MS)
      }
    })
  })
}

export async function fetchQoderRateLimits(
  options: FetchQoderRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  const cancelled = (authProvenance?: string): ProviderRateLimits =>
    makeFailure(
      'error',
      'usage-unavailable',
      'Qoder usage refresh was cancelled.',
      now(),
      authProvenance
    )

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
    const authProvenance = auth.authProvenance
    if (options.signal?.aborted) {
      return cancelled(authProvenance)
    }
    if (auth.error) {
      return makeFailure(
        'error',
        auth.failureKind ?? 'usage-unavailable',
        auth.error,
        now(),
        authProvenance
      )
    }
    if (!auth.loggedIn) {
      return makeFailure(
        'unavailable',
        'missing-credentials',
        'Sign in with `qodercli login` to view Qoder usage.',
        now(),
        authProvenance
      )
    }

    let raw: string
    try {
      raw = await probeQoderUsageViaPty(cli, options.signal)
    } catch (error) {
      if (options.signal?.aborted) {
        return cancelled(authProvenance)
      }
      return makeFailure(
        'error',
        'usage-unavailable',
        error instanceof Error ? error.message : 'Could not fetch Qoder usage.',
        now(),
        authProvenance
      )
    }
    if (options.signal?.aborted) {
      return cancelled(authProvenance)
    }

    // Re-read status after the interactive probe so balances cannot be attributed to a login that changed mid-read.
    const verifiedAuth = await readQoderAuthStatus({ cli, signal: options.signal })
    if (options.signal?.aborted) {
      return cancelled(verifiedAuth.authProvenance ?? authProvenance)
    }
    if (verifiedAuth.error) {
      return makeFailure(
        'error',
        verifiedAuth.failureKind ?? 'usage-unavailable',
        'Could not verify the Qoder account after reading usage.',
        now(),
        verifiedAuth.authProvenance ?? 'qoder:unverified'
      )
    }
    if (!verifiedAuth.loggedIn) {
      return makeFailure(
        'unavailable',
        'missing-credentials',
        'Qoder signed out while reading usage.',
        now(),
        verifiedAuth.authProvenance
      )
    }
    const verifiedProvenance = verifiedAuth.authProvenance
    if (verifiedProvenance !== authProvenance) {
      return makeFailure(
        'error',
        'usage-unavailable',
        'Qoder account changed while reading usage.',
        now(),
        verifiedProvenance
      )
    }
    const parsed = parseQoderUsageText(raw)
    if (!parsed) {
      return makeFailure(
        'error',
        'parse',
        'Qoder CLI did not return recognizable usage statistics.',
        now(),
        verifiedProvenance
      )
    }
    return buildQoderRateLimits(
      parsed,
      now(),
      verifiedProvenance ? { authProvenance: verifiedProvenance } : undefined
    )
  })
}
