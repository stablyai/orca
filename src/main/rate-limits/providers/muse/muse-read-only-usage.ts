import type { runProcess } from '@orca/process-host'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readMuseVersionFile, type MuseInstall } from './muse-install-layout'
import { parseMuseUsageStdout } from './muse-usage-response'

// `muse usage --json` reads the subscription allowance without a model turn (Muse 1.4.13+).
const MUSE_USAGE_ARGS: readonly string[] = ['usage', '--json']
// The shared fetch queue waits for Muse, so cap the read-only poll near 8s. Warm reads take ~1s.
const MUSE_USAGE_TIMEOUT_MS = 6_000

export function musePassiveFailure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  updatedAt: number
): ProviderRateLimits {
  return {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt,
    error,
    status,
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], probeMode: 'passive', failureKind }
  }
}

function showsSignedOut(output: string): boolean {
  // Muse 1.4.14 prints "not logged in: run `muse login` first".
  return /\bnot (?:logged|signed) in\b/i.test(output)
}

export async function readOnlyMuseUsage(options: {
  install: MuseInstall
  runMuseCommand: (args: readonly string[], timeoutMs: number) => ReturnType<typeof runProcess>
  signal?: AbortSignal
  now: () => number
}): Promise<{ reading: ProviderRateLimits; accountHint: string | null }> {
  const { install, runMuseCommand, signal, now } = options
  const cancelled = (): ProviderRateLimits =>
    musePassiveFailure('error', 'usage-unavailable', 'Muse usage refresh was cancelled.', now())

  const result = await runMuseCommand(MUSE_USAGE_ARGS, MUSE_USAGE_TIMEOUT_MS)
  if (signal?.aborted) {
    return { reading: cancelled(), accountHint: null }
  }
  // A Muse update swapped the active build mid-call; don't trust that reading.
  if (
    install.kind === 'versioned' &&
    (await readMuseVersionFile(install.versionFile)) !== install.version
  ) {
    return {
      reading: musePassiveFailure(
        'error',
        'usage-unavailable',
        'Muse usage is unavailable. Muse updated during the refresh.',
        now()
      ),
      accountHint: null
    }
  }
  if (result.timedOut || result.signal !== null) {
    return {
      reading: musePassiveFailure(
        'error',
        'usage-unavailable',
        'Muse usage is unavailable. The Muse CLI did not answer in time.',
        now()
      ),
      accountHint: null
    }
  }
  if (result.code !== 0) {
    return {
      reading: showsSignedOut(`${result.stdout}\n${result.stderr}`)
        ? musePassiveFailure(
            'unavailable',
            'missing-credentials',
            'Muse usage is unavailable. Sign in with `muse login`, then refresh usage.',
            now()
          )
        : musePassiveFailure(
            'error',
            'server',
            'Muse usage is unavailable. The Muse allowance request failed.',
            now()
          ),
      accountHint: null
    }
  }
  const parsed = parseMuseUsageStdout(result.stdout, now())
  if (!parsed) {
    return {
      reading: musePassiveFailure(
        'error',
        'parse',
        'Muse usage is unavailable. The Muse CLI returned an unrecognized usage response.',
        now()
      ),
      accountHint: null
    }
  }
  if (parsed.kind === 'ok') {
    return { reading: parsed.limits, accountHint: parsed.accountHint ?? null }
  }
  return {
    reading: musePassiveFailure('unavailable', parsed.failureKind, parsed.message, now()),
    accountHint: parsed.accountHint
  }
}
