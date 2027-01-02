import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import {
  isUnattributedRetryPending,
  readWslProviderUsage,
  requestWslOwnerUsage,
  rereadStoppedWslOwnerUsage,
  subscribeWslOwnerUsage,
  wslProviderUsageKey,
  type WslProviderSelection,
  type WslProviderUsageEntry
} from '@/runtime/provider-accounts/observations/wsl-owner-usage-store'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getClaudeStatusActiveId } from '../accounts/status-bar-claude-accounts'
import { getCodexStatusActiveId } from '../accounts/status-bar-codex-accounts'
import { isProviderConfigured } from '../composition/status-bar-provider-visibility'
import { isFirstReadingPending, type OwnerUsageState } from './owner-usage-rate-limits'
import {
  isChatBillingOnlyPush,
  useWslAntigravityOwnerUsage
} from './use-wsl-antigravity-owner-usage'
import {
  wslOwnerRateLimits,
  type WslProviderState,
  type WslReadProvider
} from './wsl-owner-rate-limits'

// Why: a timer firing a hair early must still find the reading due.
const EXPIRY_SLACK_MS = 50
const WSL_READ_PROVIDERS = ['claude', 'codex', 'antigravity', 'copilot', 'grok'] as const
const NO_PROVIDERS: readonly WslReadProvider[] = []

function isDistroTarget(target: RateLimitRuntimeTarget | undefined, distro: string): boolean {
  return target?.runtime === 'wsl' && target.wslDistro?.toLowerCase() === distro.toLowerCase()
}

function isProviderDisabledSnapshot(provider: ProviderRateLimits | null | undefined): boolean {
  return (
    provider?.status === 'unavailable' &&
    provider.updatedAt === 0 &&
    provider.error === null &&
    provider.usageMetadata === undefined
  )
}

function selectedAccount(
  settings: GlobalSettings | null,
  distro: string,
  provider: RuntimeTargetUsageProvider
): string | null {
  const target = { runtime: 'wsl', wslDistro: distro } as const
  return provider === 'claude'
    ? (getClaudeStatusActiveId(
        {
          accounts: [],
          activeAccountId: settings?.activeClaudeManagedAccountId ?? null,
          activeAccountIdsByRuntime: settings?.activeClaudeManagedAccountIdsByRuntime
        },
        target
      ) ?? null)
    : getCodexStatusActiveId(
        {
          activeAccountId: settings?.activeCodexManagedAccountId ?? null,
          activeAccountIdsByRuntime: settings?.activeCodexManagedAccountIdsByRuntime
        },
        target
      )
}

function useEntry(key: string | null): WslProviderUsageEntry | null {
  const subscribe = useCallback(
    (listener: () => void) => (key ? subscribeWslOwnerUsage(key, listener) : () => undefined),
    [key]
  )
  const read = useCallback(() => readWslProviderUsage(key), [key])
  return useSyncExternalStore(subscribe, read, read)
}

function providerState(
  live: boolean,
  liveReading: ProviderRateLimits | null,
  entry: WslProviderUsageEntry | null
): WslProviderState {
  if (live) {
    return { kind: 'value', reading: liveReading }
  }
  if (!entry || entry.usage.kind === 'pending') {
    return { kind: 'pending' }
  }
  return entry.usage.kind === 'failed'
    ? { kind: 'failed', reason: entry.usage.reason }
    : { kind: 'value', reading: entry.usage.reading }
}

/** A WSL host's distro usage, read on this desktop without switching its own fetch target. */
export function useWslOwnerUsage(
  distro: string | null,
  local: RateLimitState,
  ownerLabel: string,
  options?: { includeAntigravity?: boolean }
): {
  state: OwnerUsageState | null
  /** Providers the distro has not answered for yet; the rest are settled. */
  pendingProviders: readonly ProviderRateLimits['provider'][]
  refresh: (
    displayedAccounts?: readonly RuntimeTargetUsageProvider[],
    refreshProvider?: ProviderRateLimits['provider']
  ) => Promise<void>
} {
  const t = useTranslate()
  // Why: a switch changes these, so the distro re-reads without any switcher calling in.
  const claudeAccount = useAppStoreKey('settings', (settings) =>
    distro ? selectedAccount(settings, distro, 'claude') : null
  )
  const codexAccount = useAppStoreKey('settings', (settings) =>
    distro ? selectedAccount(settings, distro, 'codex') : null
  )
  // Why: a provider the desktop already fetches for this distro uses its live state, not a copy.
  const claudeLive = distro !== null && isDistroTarget(local.claudeTarget, distro)
  const codexLive = distro !== null && isDistroTarget(local.codexTarget, distro)
  // Why no key: dropping the subscription evicts a cached reading the moment OAuth usage is turned off.
  const claudeOAuthUsageOff = useAppStoreKey(
    'settings',
    (settings) => settings?.claudeOAuthUsageEnabled === false
  )
  const claudeKey =
    distro && !claudeLive && !claudeOAuthUsageOff
      ? wslProviderUsageKey(distro, 'claude', claudeAccount)
      : null
  const codexKey = distro && !codexLive ? wslProviderUsageKey(distro, 'codex', codexAccount) : null
  // Why: mirror main's Copilot usage policy so disabled Copilot neither sends IPC nor caches a 90s skipped null.
  const copilotEnabled = useAppStoreFields(
    ['settings', 'statusBarVisible', 'statusBarItems'],
    (s) =>
      (s.statusBarItems ? s.statusBarItems.includes('copilot') : true) &&
      (isTuiAgentEnabled('copilot', s.settings?.disabledTuiAgents) || s.statusBarVisible !== false)
  )
  // Why no isSetUpHere: Copilot and Grok are often signed in only inside the distro; without a
  // sign-in there each read is one file check, then a 30-minute cooldown.
  const copilotKey =
    distro && copilotEnabled && !isProviderDisabledSnapshot(local.copilot)
      ? wslProviderUsageKey(distro, 'copilot', null)
      : null
  const grokEnabled = useAppStoreFields(
    ['settings', 'statusBarVisible', 'statusBarItems'],
    (s) =>
      s.statusBarVisible !== false &&
      isTuiAgentEnabled('grok', s.settings?.disabledTuiAgents) &&
      (s.statusBarItems ? s.statusBarItems.includes('grok') : true)
  )
  const grokKey =
    distro && grokEnabled && !isProviderDisabledSnapshot(local.grok)
      ? wslProviderUsageKey(distro, 'grok', null)
      : null
  const claudeEntry = useEntry(claudeKey)
  const codexEntry = useEntry(codexKey)
  const copilotEntry = useEntry(copilotKey)
  const grokEntry = useEntry(grokKey)
  const anyKey = Boolean(claudeKey || codexKey || copilotKey || grokKey)
  const antigravity = useWslAntigravityOwnerUsage(
    distro,
    local,
    options?.includeAntigravity ?? true
  )
  const selection = useMemo<WslProviderSelection>(
    () => ({
      ...(claudeKey ? { claude: claudeAccount } : {}),
      ...(codexKey ? { codex: codexAccount } : {}),
      ...(copilotKey ? { copilot: null } : {}),
      ...(grokKey ? { grok: null } : {})
    }),
    [claudeKey, codexKey, copilotKey, grokKey, claudeAccount, codexAccount]
  )

  useEffect(() => {
    if (!distro || !anyKey) {
      return
    }
    const read = (): void => void requestWslOwnerUsage(distro, selection)
    read()
    window.addEventListener('focus', read)
    const stopRunning = subscribeWslDistroRunning((running) => {
      if (running === distro.toLowerCase()) {
        rereadStoppedWslOwnerUsage(distro, selection)
      }
    })
    return () => {
      window.removeEventListener('focus', read)
      stopRunning()
    }
  }, [distro, anyKey, selection])

  // Why: piggyback on the desktop poller instead of running a separate idle timer. Every poll
  // cycle pushes a new state object even when provider stamps are gated or null (WSL-only
  // credentials); the non-forced request is a local TTL check, so extra pushes cost no IPC.
  const lastLocalRef = useRef(local)
  useEffect(() => {
    if (local === lastLocalRef.current) {
      return
    }
    const billingOnly = isChatBillingOnlyPush(lastLocalRef.current, local)
    lastLocalRef.current = local
    if (distro && anyKey && !billingOnly && isOrcaWindowForegroundFocused()) {
      void requestWslOwnerUsage(distro, selection)
    }
  }, [distro, anyKey, selection, local])

  // Why: retry only when main could not attribute a mid-switch read, never on a settled reading.
  const retryAt = Math.min(
    isUnattributedRetryPending(claudeEntry) ? (claudeEntry?.expiresAt ?? Infinity) : Infinity,
    isUnattributedRetryPending(codexEntry) ? (codexEntry?.expiresAt ?? Infinity) : Infinity
  )
  useEffect(() => {
    if (!distro || !Number.isFinite(retryAt)) {
      return
    }
    const delay = Math.max(0, retryAt - Date.now()) + EXPIRY_SLACK_MS
    // Why skip in the background: the focus listener re-reads when the window comes back.
    const reread = (): void => {
      if (isOrcaWindowForegroundFocused()) {
        void requestWslOwnerUsage(distro, selection)
      }
    }
    const timer = setTimeout(reread, delay)
    return () => clearTimeout(timer)
  }, [distro, selection, retryAt])

  const { state, pendingProviders } = useMemo<{
    state: OwnerUsageState | null
    pendingProviders: readonly WslReadProvider[]
  }>(() => {
    if (!distro) {
      return { state: null, pendingProviders: NO_PROVIDERS }
    }
    const providers: Partial<Record<WslReadProvider, WslProviderState>> &
      Record<'claude' | 'codex' | 'antigravity', WslProviderState> = {
      claude:
        claudeOAuthUsageOff && !claudeLive
          ? { kind: 'value' as const, reading: null }
          : providerState(claudeLive, local.claude, claudeEntry),
      codex: providerState(codexLive, local.codex, codexEntry),
      antigravity: antigravity.provider,
      copilot: copilotKey
        ? providerState(false, null, copilotEntry)
        : { kind: 'value' as const, reading: null },
      grok: grokKey
        ? providerState(false, null, grokEntry)
        : { kind: 'value' as const, reading: null }
    }
    const notShown = t(
      'auto.components.status.bar.UsageRosterPanel.wslUsageNotShown',
      "WSL usage isn't shown yet"
    )
    const copy = { ownerLabel, notShown }
    return {
      state: {
        kind: 'remote',
        ownerLabel,
        rateLimits: wslOwnerRateLimits(local, distro, providers, copy, t, antigravity.accounts)
      },
      pendingProviders: WSL_READ_PROVIDERS.filter((id) => {
        const provider = providers[id]
        return (
          provider?.kind === 'pending' ||
          (provider?.kind === 'value' && isFirstReadingPending(provider.reading))
        )
      })
    }
  }, [
    distro,
    local,
    claudeLive,
    codexLive,
    claudeOAuthUsageOff,
    claudeEntry,
    codexEntry,
    copilotEnabled,
    copilotKey,
    copilotEntry,
    grokKey,
    grokEntry,
    antigravity.provider,
    antigravity.accounts,
    ownerLabel,
    t
  ])

  const { claudeTarget, codexTarget } = local
  // Why: these chips show this desktop's saved-key reading; a disabled one stays unfetched.
  const refreshGlm = local.zcodePlanApiKeyConfigured === true && isProviderConfigured(local.zcode)
  const refreshDeepSeek =
    local.deepseekApiKeyConfigured === true && isProviderConfigured(local.deepseek)
  const refreshRadius =
    local.radiusAuthConfigured === true && isProviderConfigured(local.radius)
  const { triggerRefresh: refreshAntigravity } = antigravity
  const refresh = useCallback(
    async (
      displayedAccounts: readonly RuntimeTargetUsageProvider[] = ['claude', 'codex'],
      refreshProvider?: ProviderRateLimits['provider']
    ) => {
      if (!distro) {
        return
      }
      const all = refreshProvider === undefined
      // Why: a live provider refreshes through the desktop's own poller; the rest re-read the distro.
      const showClaude = all ? displayedAccounts.includes('claude') : refreshProvider === 'claude'
      const showCodex = all ? displayedAccounts.includes('codex') : refreshProvider === 'codex'
      const showCopilot = (all || refreshProvider === 'copilot') && copilotKey !== null
      const showGrok = (all || refreshProvider === 'grok') && grokKey !== null
      // Antigravity runs on its own slow CLI lane; never block Claude/Codex/GLM refresh behind it.
      if (all || refreshProvider === 'antigravity') {
        refreshAntigravity()
      }
      await Promise.all([
        (showClaude && claudeKey) || (showCodex && codexKey) || showCopilot || showGrok
          ? requestWslOwnerUsage(
              distro,
              {
                ...(showClaude && claudeKey ? { claude: claudeAccount } : {}),
                ...(showCodex && codexKey ? { codex: codexAccount } : {}),
                ...(showCopilot ? { copilot: null } : {}),
                ...(showGrok ? { grok: null } : {})
              },
              true
            )
          : null,
        claudeLive && showClaude
          ? window.api.rateLimits.refreshClaudeForTarget(claudeTarget)
          : null,
        codexLive && showCodex ? window.api.rateLimits.refreshCodexForTarget(codexTarget) : null,
        (all || refreshProvider === 'zcode') && refreshGlm
          ? window.api.rateLimits.refreshZcode()
          : null,
        (all || refreshProvider === 'deepseek') && refreshDeepSeek
          ? window.api.rateLimits.refreshDeepSeek()
          : null,
        (all || refreshProvider === 'radius') && refreshRadius
          ? window.api.rateLimits.refreshRadius()
          : null
      ])
    },
    [
      distro,
      claudeKey,
      codexKey,
      copilotKey,
      grokKey,
      claudeAccount,
      codexAccount,
      claudeLive,
      codexLive,
      claudeTarget,
      codexTarget,
      refreshAntigravity,
      refreshGlm,
      refreshDeepSeek,
      refreshRadius
    ]
  )

  return { state, pendingProviders, refresh }
}
