import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach } from 'vitest'
import type { runProcess } from '@orca/process-host'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  fetchMuseRateLimits as fetchMuseRateLimitsActual,
  type FetchMuseRateLimitsOptions
} from './muse-usage-fetcher'
import { deriveMuseAccountKey } from './muse-probe-policy'

export type ProcessSpec = Parameters<typeof runProcess>[0]
type ProcessResult = Awaited<ReturnType<typeof runProcess>>

export const NOW = 1_800_000_000_000
export const fetchMuseRateLimits = (options: FetchMuseRateLimitsOptions) => {
  const run = options.runCommand
  return fetchMuseRateLimitsActual({
    ...options,
    runCommand:
      run &&
      (async (spec) => {
        const result = await run(spec)
        if (spec.args?.[0] !== 'usage') {
          return result
        }
        try {
          const payload: Record<string, unknown> = JSON.parse(result.stdout)
          payload.accountId ??= spec.env?.HOME
          return { ...result, stdout: JSON.stringify(payload) }
        } catch {
          return result
        }
      })
  })
}
export const HELP_WITH_USAGE =
  'Usage: muse [options]\n\nCommands:\n  usage  Show allowance\n  serve  Start MSP\n'

const tempDirs: string[] = []
export function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

export function okCmd(stdout: string, code = 0, stderr = ''): ProcessResult {
  return {
    stdout,
    stderr,
    code,
    signal: null,
    timedOut: false
  }
}

export function makeRunCommand(
  respond: (spec: ProcessSpec) => ProcessResult
): (spec: ProcessSpec) => Promise<ProcessResult> {
  return async (spec) => respond(spec)
}

export function usageJson(options: {
  used5h?: number
  usedWeekly?: number
  asOfMs?: number | null
  allowance?: 'present' | null
  reason?: string | null
  accountId?: string
}): string {
  if (options.allowance === null) {
    return JSON.stringify({
      schemaVersion: 1,
      ...(options.accountId ? { accountId: options.accountId } : {}),
      allowance: null,
      reason: options.reason ?? 'server_sent_no_usage',
      hint: null
    })
  }
  return JSON.stringify({
    schemaVersion: 1,
    ...(options.accountId ? { accountId: options.accountId } : {}),
    allowance: {
      asOfMs: options.asOfMs ?? NOW - 60_000,
      tier: 'Muse Code Everyday Usage',
      window: {
        usedPercent: options.used5h ?? 15,
        resetsAtMs: NOW + 3 * 60 * 60_000
      },
      weekly: {
        usedPercent: options.usedWeekly ?? 8,
        resetsAtMs: NOW + 5 * 24 * 60 * 60_000
      },
      source: 'mint'
    },
    reason: null,
    hint: null
  })
}

export function previousValidForAccount(accountKey: string): ProviderRateLimits {
  return {
    provider: 'muse',
    session: {
      usedPercent: 42,
      windowMinutes: 300,
      resetsAt: NOW + 60_000,
      resetDescription: null
    },
    weekly: {
      usedPercent: 19,
      windowMinutes: 10_080,
      resetsAt: NOW + 3_600_000,
      resetDescription: null
    },
    updatedAt: NOW - 2 * 60 * 60_000,
    planType: 'Muse Code Everyday Usage',
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      probeMode: 'passive',
      observedAtMs: NOW - 2 * 60 * 60_000,
      accountKey,
      accountIdentityVerified: true
    }
  }
}

export function previousValidFor(stateDir: string): ProviderRateLimits {
  return previousValidForAccount(
    deriveMuseAccountKey({
      env: { HOME: stateDir },
      accountHint: `accountId:${stateDir}`
    })!
  )
}
