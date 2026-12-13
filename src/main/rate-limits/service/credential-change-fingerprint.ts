import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getCodexHomePath } from '../providers/codex/codex-backend-auth'
import { codebuddyCredentialWatchPaths } from '../providers/codebuddy/codebuddy-credentials'
import { observeClaudeCredentialChange } from '../../claude-accounts/runtime-auth/claude-login-renewal-due'

export type CredentialWatchedProvider = 'claude' | 'codex' | 'kimi' | 'codebuddy'

type CredentialFingerprintEntry = {
  paths: readonly string[]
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

export function claudeCredentialWatchPaths(configDir: string | null | undefined): string[] {
  return configDir ? [join(configDir, '.credentials.json')] : []
}

export function codexCredentialWatchPaths(codexHomePath: string | null | undefined): string[] {
  return [join(getCodexHomePath(codexHomePath), 'auth.json')]
}

export function kimiCredentialWatchPaths(kimiHomePath: string | null | undefined): string[] {
  const credentialsDir = kimiHomePath ? join(kimiHomePath, 'credentials') : null
  return credentialsDir ? [join(credentialsDir, 'kimi-code.json'), credentialsDir] : []
}

export const CREDENTIAL_WATCHED_PROVIDERS = ['claude', 'codex', 'kimi', 'codebuddy'] as const

const WATCH_PATHS_BY_PROVIDER = {
  claude: claudeCredentialWatchPaths,
  codex: codexCredentialWatchPaths,
  kimi: kimiCredentialWatchPaths,
  codebuddy: codebuddyCredentialWatchPaths
}

export function hostCredentialWatchPaths(
  provider: CredentialWatchedProvider,
  homeOrConfigDir: string | null | undefined
): string[] {
  return WATCH_PATHS_BY_PROVIDER[provider](homeOrConfigDir)
}

/** Tracks host credential stat fingerprints with bounded, coalesced checks so external CLI logins recover promptly. */
export class CredentialChangeWatcher {
  private readonly entries = new Map<CredentialWatchedProvider, CredentialFingerprintEntry>()
  private readonly tokens = new Map<CredentialWatchedProvider, number>()
  private inFlightRefresh: Promise<CredentialWatchedProvider[]> | null = null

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
    signal?: AbortSignal
  ): Promise<void> {
    if (runtime !== 'host') {
      this.clear(provider)
      return Promise.resolve()
    }
    return this.capture(provider, hostCredentialWatchPaths(provider, homeOrConfigDir), signal)
  }

  async watchFullCycleHost(
    claude: {
      gated: boolean
      runtime: 'host' | 'wsl'
      configDir: string | null | undefined
      signal: AbortSignal
    },
    codex: {
      gated: boolean
      runtime: 'host' | 'wsl'
      homePath: string | null
      signal: AbortSignal
    },
    signal: AbortSignal
  ): Promise<boolean> {
    await Promise.all([
      !claude.gated &&
        this.watchHost(
          'claude',
          claude.runtime,
          claude.configDir,
          AbortSignal.any([signal, claude.signal])
        ),
      !codex.gated &&
        this.watchHost(
          'codex',
          codex.runtime,
          codex.homePath,
          AbortSignal.any([signal, codex.signal])
        )
    ])
    return signal.aborted
  }

  async capture(
    provider: CredentialWatchedProvider,
    paths: readonly string[],
    signal?: AbortSignal
  ): Promise<void> {
    if (paths.length === 0) {
      this.clear(provider)
      return
    }
    const token = this.nextToken(provider)
    const fingerprint = await readCredentialPathsFingerprint(paths, signal)
    if (signal?.aborted || this.tokens.get(provider) !== token || fingerprint === 'unreadable') {
      return
    }
    observeClaudeCredentialChange(provider, this.entries.get(provider)?.fingerprint, fingerprint)
    this.entries.set(provider, { paths, fingerprint, token })
  }

  refreshChanged(args: {
    getLimits: (provider: CredentialWatchedProvider) => ProviderRateLimits | null
    isStopped: () => boolean
    isEligible: (provider: CredentialWatchedProvider) => boolean
  }): Promise<CredentialWatchedProvider[]> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh
    }
    const providers = CREDENTIAL_WATCHED_PROVIDERS.filter((provider) => {
      if (!this.entries.has(provider) || !args.isEligible(provider)) {
        return false
      }
      const status = args.getLimits(provider)?.status
      return status === 'unavailable' || status === 'error'
    })
    if (providers.length === 0) {
      return Promise.resolve([])
    }
    const run = (async (): Promise<CredentialWatchedProvider[]> => {
      const changed: {
        provider: CredentialWatchedProvider
        entry: CredentialFingerprintEntry
        current: string
      }[] = []
      await Promise.all(
        providers.map(async (provider) => {
          const entry = this.entries.get(provider)
          if (!entry) {
            return
          }
          const current = await readCredentialPathsFingerprint(entry.paths)
          if (
            this.entries.get(provider) !== entry ||
            current === entry.fingerprint ||
            current === 'missing' ||
            current === 'unreadable'
          ) {
            return
          }
          changed.push({ provider, entry, current })
        })
      )
      const ready: CredentialWatchedProvider[] = []
      for (const { provider, entry, current } of changed) {
        if (
          args.isStopped() ||
          !args.isEligible(provider) ||
          this.entries.get(provider) !== entry
        ) {
          continue
        }
        observeClaudeCredentialChange(provider, entry.fingerprint, current)
        entry.fingerprint = current
        ready.push(provider)
      }
      return ready
    })()
    this.inFlightRefresh = run
    const cleanup = (): void => {
      if (this.inFlightRefresh === run) {
        this.inFlightRefresh = null
      }
    }
    run.then(cleanup, cleanup)
    return run
  }

  async refreshAndDispatch(args: {
    getLimits: (provider: CredentialWatchedProvider) => ProviderRateLimits | null
    canContinue: () => boolean
    isEligible: (provider: CredentialWatchedProvider) => boolean
    canDeferToFullPlan: (now: number) => boolean
    resetBackoff: (provider: CredentialWatchedProvider, now: number) => void
    fetchProvider: (provider: CredentialWatchedProvider) => Promise<void>
  }): Promise<void> {
    const providers = await this.refreshChanged({
      getLimits: args.getLimits,
      isStopped: () => !args.canContinue(),
      isEligible: args.isEligible
    })
    if (providers.length === 0 || !args.canContinue()) {
      return
    }
    const now = Date.now()
    for (const provider of providers) {
      args.resetBackoff(provider, now)
    }
    if (args.canDeferToFullPlan(now)) {
      return
    }
    for (const provider of providers) {
      if (!args.canContinue()) {
        break
      }
      await args.fetchProvider(provider).catch(() => {})
    }
  }
}
