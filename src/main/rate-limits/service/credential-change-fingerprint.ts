import { stat } from 'node:fs/promises'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  CREDENTIAL_WATCHED_PROVIDERS,
  hostCredentialWatchPaths,
  type CredentialWatchedProvider
} from './credential-watch-paths'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import {
  claudeWindowsLoginFingerprint,
  type ClaudeWindowsLoginLocation
} from '../../claude-accounts/runtime-auth/claude-windows-credentials'
import { observeClaudeCredentialChange } from '../../claude-accounts/runtime-auth/claude-login-renewal-due'

export type { CredentialWatchedProvider }

type CredentialFingerprintEntry = {
  paths: readonly string[]
  claudeLogin?: ClaudeWindowsLoginLocation
  fingerprint: string
  token: number
}

const CREDENTIAL_STAT_TIMEOUT_MS = 1_000
type PendingStat = { waiters: Set<(value: string) => void> }
const pendingStatByPath = new Map<string, PendingStat>()

function subscribeStat(filePath: string, onSettled: (value: string) => void): () => void {
  let entry = pendingStatByPath.get(filePath)
  if (!entry) {
    entry = { waiters: new Set() }
    pendingStatByPath.set(filePath, entry)
    const current = entry
    const deliver = (value: string): void => {
      if (pendingStatByPath.get(filePath) === current) {
        pendingStatByPath.delete(filePath)
      }
      const listeners = [...current.waiters]
      current.waiters.clear()
      for (const listener of listeners) {
        listener(value)
      }
    }
    stat(filePath).then(
      (info) => deliver(`${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`),
      (error: unknown) => {
        const code = (error as NodeJS.ErrnoException | null)?.code
        deliver(code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable')
      }
    )
  }
  entry.waiters.add(onSettled)
  return () => {
    entry.waiters.delete(onSettled)
  }
}

export function readCredentialPathsFingerprint(
  paths: readonly string[],
  signal?: AbortSignal
): Promise<string> {
  if (paths.length === 0) {
    return Promise.resolve('missing')
  }
  if (signal?.aborted) {
    return Promise.resolve('unreadable')
  }
  return new Promise<string>((resolve) => {
    let settled = false
    let remaining = paths.length
    const parts = Array.from<string>({ length: paths.length })
    const unsubscribes: (() => void)[] = []
    let timeoutId: ReturnType<typeof setTimeout> | null = null
    const finish = (value: string): void => {
      if (settled) {
        return
      }
      settled = true
      if (timeoutId) {
        clearTimeout(timeoutId)
      }
      signal?.removeEventListener('abort', onAbort)
      for (const unsubscribe of unsubscribes) {
        unsubscribe()
      }
      resolve(value)
    }
    const onAbort = (): void => finish('unreadable')
    timeoutId = setTimeout(() => finish('unreadable'), CREDENTIAL_STAT_TIMEOUT_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    paths.forEach((filePath, index) => {
      unsubscribes.push(
        subscribeStat(filePath, (value) => {
          if (settled) {
            return
          }
          parts[index] = value
          remaining -= 1
          if (remaining > 0) {
            return
          }
          if (parts.every((part) => part === 'missing')) {
            finish('missing')
          } else if (parts.some((part) => part === 'unreadable')) {
            finish('unreadable')
          } else {
            finish(parts.join('|'))
          }
        })
      )
    })
  })
}

const pendingClaudeEntries = new Map<string, Promise<string | undefined>>()

/** The entry Claude keeps the login in, or the file where that is the login; undefined with neither. */
async function readLoginFingerprint(
  { paths, claudeLogin }: Pick<CredentialFingerprintEntry, 'paths' | 'claudeLogin'>,
  signal?: AbortSignal
): Promise<string | undefined> {
  let entry: string | undefined
  if (claudeLogin && process.platform === 'win32') {
    // One limit covers the entry and the file.
    const limit = AbortSignal.timeout(CREDENTIAL_STAT_TIMEOUT_MS)
    signal = signal ? AbortSignal.any([signal, limit]) : limit
    const { credentialsFileConfigDir, keychainConfigDir } = claudeLogin
    const key = JSON.stringify([credentialsFileConfigDir, keychainConfigDir])
    entry = await waitForPromiseWithSignal(
      dedupeInFlightRun(pendingClaudeEntries, key, () =>
        claudeWindowsLoginFingerprint(claudeLogin)
      ),
      signal
    ).catch(() => 'unreadable')
  }
  if (paths.length === 0 || (entry && entry !== 'missing')) {
    return entry
  }
  return readCredentialPathsFingerprint(paths, signal)
}

type FullCycleWatchTarget = { gated: boolean; runtime: 'host' | 'wsl'; signal: AbortSignal }

type CredentialRefreshArgs = {
  getLimits: (provider: CredentialWatchedProvider) => ProviderRateLimits | null
  canContinue: () => boolean
  isEligible: (provider: CredentialWatchedProvider) => boolean
  canDeferToFullPlan: (now: number) => boolean
  resetBackoff: (provider: CredentialWatchedProvider, now: number) => void
  fetchProvider: (provider: CredentialWatchedProvider) => Promise<void>
}

/** Tracks host credential stat fingerprints with bounded, coalesced checks so external CLI logins recover promptly. */
export class CredentialChangeWatcher {
  private readonly entries = new Map<CredentialWatchedProvider, CredentialFingerprintEntry>()
  private readonly tokens = new Map<CredentialWatchedProvider, number>()
  private inFlightScan: Promise<boolean> | null = null
  private readonly inFlightDispatches = new Map<CredentialWatchedProvider, Promise<boolean>>()

  private nextToken(provider: CredentialWatchedProvider): number {
    const next = (this.tokens.get(provider) ?? 0) + 1
    this.tokens.set(provider, next)
    return next
  }

  clear(provider: CredentialWatchedProvider): void {
    this.nextToken(provider)
    this.entries.delete(provider)
  }

  watchHost(
    provider: CredentialWatchedProvider,
    runtime: 'host' | 'wsl',
    homeOrConfigDir: string | null | undefined,
    signal?: AbortSignal,
    claudeLogin?: ClaudeWindowsLoginLocation
  ): Promise<void> {
    if (runtime !== 'host') {
      this.clear(provider)
      return Promise.resolve()
    }
    const paths = hostCredentialWatchPaths(provider, homeOrConfigDir)
    return this.capture(provider, paths, signal, claudeLogin)
  }

  async watchFullCycleHost(
    claude: FullCycleWatchTarget & {
      configDir: string | null | undefined
      login: ClaudeWindowsLoginLocation
    },
    codex: FullCycleWatchTarget & { homePath: string | null },
    signal: AbortSignal
  ): Promise<boolean> {
    const watch = (
      provider: 'claude' | 'codex',
      target: FullCycleWatchTarget,
      dir: string | null | undefined,
      login?: ClaudeWindowsLoginLocation
    ) =>
      !target.gated &&
      this.watchHost(provider, target.runtime, dir, AbortSignal.any([signal, target.signal]), login)
    await Promise.all([
      watch('claude', claude, claude.configDir, claude.login),
      watch('codex', codex, codex.homePath)
    ])
    return signal.aborted
  }

  async capture(
    provider: CredentialWatchedProvider,
    paths: readonly string[],
    signal?: AbortSignal,
    claudeLogin?: ClaudeWindowsLoginLocation
  ): Promise<void> {
    if (paths.length === 0 && !claudeLogin) {
      this.clear(provider)
      return
    }
    const token = this.nextToken(provider)
    const fingerprint = await readLoginFingerprint({ paths, claudeLogin }, signal)
    if (signal?.aborted || this.tokens.get(provider) !== token || fingerprint === 'unreadable') {
      return
    }
    if (fingerprint === undefined) {
      this.clear(provider)
      return
    }
    observeClaudeCredentialChange(provider, this.entries.get(provider)?.fingerprint, fingerprint)
    this.entries.set(provider, { paths, claudeLogin, fingerprint, token })
  }

  async refreshAndDispatch(args: CredentialRefreshArgs): Promise<void> {
    while (args.canContinue()) {
      if (this.inFlightScan) {
        if (await this.inFlightScan) {
          return
        }
        continue
      }
      const providers = CREDENTIAL_WATCHED_PROVIDERS.filter((provider) => {
        if (!this.entries.has(provider) || !args.isEligible(provider)) {
          return false
        }
        const status = args.getLimits(provider)?.status
        // CodeBuddy's switchable CLI login invalidates a healthy balance too; a changed file
        // dispatches a watch read that replaces the slot before the next viewer sees it.
        return (
          status === 'unavailable' ||
          status === 'error' ||
          (provider === 'codebuddy' && status === 'ok')
        )
      })
      if (providers.length === 0) {
        return
      }
      const scan = this.scanAndDispatch(providers, args, () => {
        if (this.inFlightScan === scan) {
          this.inFlightScan = null
        }
      })
      this.inFlightScan = scan
      if (await scan) {
        return
      }
    }
  }

  /** Returns false when this caller stopped before finishing so waiting callers rescan. */
  private async scanAndDispatch(
    providers: readonly CredentialWatchedProvider[],
    args: CredentialRefreshArgs,
    clearScan: () => void
  ): Promise<boolean> {
    const changed: {
      provider: CredentialWatchedProvider
      entry: CredentialFingerprintEntry
      previous: string
      current: string
    }[] = []
    try {
      await Promise.all(
        providers.map(async (provider) => {
          const entry = this.entries.get(provider)
          if (!entry) {
            return
          }
          const current = await readLoginFingerprint(entry)
          if (
            this.entries.get(provider) !== entry ||
            current === undefined ||
            current === entry.fingerprint ||
            current === 'missing' ||
            current === 'unreadable'
          ) {
            return
          }
          changed.push({ provider, entry, previous: entry.fingerprint, current })
        })
      )
    } finally {
      // Release scan coalescing once stats finish so a newer sign-in during fetch is still observed.
      clearScan()
    }

    if (!args.canContinue()) {
      return false
    }

    const ready = changed.filter(
      ({ provider, entry }) => args.isEligible(provider) && this.entries.get(provider) === entry
    )
    if (ready.length === 0) {
      const pending = new Set(
        providers
          .map((provider) => this.inFlightDispatches.get(provider))
          .filter((inFlight): inFlight is Promise<boolean> => inFlight !== undefined)
      )
      return pending.size === 0 ? true : (await Promise.all(pending)).every(Boolean)
    }

    const now = Date.now()
    for (const { provider, entry, previous, current } of ready) {
      observeClaudeCredentialChange(provider, previous, current)
      entry.fingerprint = current
      args.resetBackoff(provider, now)
    }
    // Refreshing CodeBuddy can remove the full plan that would have picked up its siblings.
    if (!ready.some(({ provider }) => provider === 'codebuddy') && args.canDeferToFullPlan(now)) {
      return true
    }

    const done = Promise.withResolvers<boolean>()
    let completed = false
    for (const { provider } of ready) {
      this.inFlightDispatches.set(provider, done.promise)
    }
    try {
      for (let i = 0; i < ready.length; i += 1) {
        const { provider } = ready[i]
        if (!args.canContinue()) {
          for (const item of ready.slice(i)) {
            if (
              this.inFlightDispatches.get(item.provider) === done.promise &&
              this.entries.get(item.provider) === item.entry &&
              item.entry.fingerprint === item.current
            ) {
              item.entry.fingerprint = item.previous
            }
          }
          return false
        }
        if (this.inFlightDispatches.get(provider) !== done.promise) {
          continue
        }
        await args.fetchProvider(provider).catch(() => {})
      }
      completed = true
      return true
    } finally {
      for (const { provider } of ready) {
        if (this.inFlightDispatches.get(provider) === done.promise) {
          this.inFlightDispatches.delete(provider)
        }
      }
      done.resolve(completed)
    }
  }
}
