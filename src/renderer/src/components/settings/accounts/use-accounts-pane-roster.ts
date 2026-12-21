import { useEffect, useReducer, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toast } from 'sonner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  watchProviderAccounts
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type {
  AttributedProviderUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameUsageSlot } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AccountAgentInventory } from './accounts-pane-types'

export type RemoteMergedUsageProvider =
  | 'claude'
  | 'codex'
  | 'grok'
  | 'cursor'
  | 'copilot'
  | 'mistral-vibe'

/** Apply only the refreshed provider's fields so overlapping refreshes never revert each other. */
export function mergeRemoteProviderUsage(
  current: RateLimitState | null,
  provider: RemoteMergedUsageProvider,
  next: RateLimitState | null
): RateLimitState | null {
  if (!next) {
    return current
  }
  if (!current) {
    return next
  }
  if (provider === 'claude') {
    return {
      ...current,
      claude: next.claude,
      claudeTarget: next.claudeTarget,
      inactiveClaudeAccounts: next.inactiveClaudeAccounts
    }
  }
  if (provider === 'codex') {
    return {
      ...current,
      codex: next.codex,
      codexTarget: next.codexTarget,
      inactiveCodexAccounts: next.inactiveCodexAccounts
    }
  }
  if (provider === 'grok') {
    return { ...current, grok: next.grok, grokAuthConfigured: next.grokAuthConfigured }
  }
  if (provider === 'mistral-vibe') {
    return { ...current, mistralVibe: next.mistralVibe }
  }
  if (provider === 'cursor') {
    return { ...current, cursor: next.cursor, cursorAuthConfigured: next.cursorAuthConfigured }
  }
  return { ...current, copilot: next.copilot, copilotAuthConfigured: next.copilotAuthConfigured }
}

export type LocalTargetUsageState = {
  claude: ProviderRateLimits | null
  codex: ProviderRateLimits | null
}

/** Preserve the last good reading for the same slot if a non-live target refresh returns a windowless error. */
export function applyLocalTargetReading(
  current: LocalTargetUsageState,
  provider: 'claude' | 'codex',
  next: ProviderRateLimits
): LocalTargetUsageState {
  const previous = current[provider]
  const failureKind = next.usageMetadata?.failureKind
  if (
    next.status === 'error' &&
    !next.session &&
    !next.weekly &&
    failureKind !== 'stale-token' &&
    failureKind !== 'missing-credentials' &&
    previous?.status === 'ok' &&
    isSameUsageSlot(previous.usageMetadata?.readingAccount, next.usageMetadata?.attemptedAccount)
  ) {
    return current
  }
  return { ...current, [provider]: next }
}

export function isSameRateLimitTarget(
  left: RateLimitRuntimeTarget,
  right: RateLimitRuntimeTarget
): boolean {
  return (
    left.runtime === right.runtime &&
    (left.runtime === 'host' ||
      (left.wslDistro ?? null)?.toLowerCase() === (right.wslDistro ?? null)?.toLowerCase())
  )
}

export function stampTargetUsageReading(
  attributed: AttributedProviderUsage | undefined,
  target: RateLimitRuntimeTarget
): ProviderRateLimits | null {
  if (!attributed?.reading || attributed.accountId === null) {
    return null
  }
  const reading = attributed.reading
  if (reading.usageMetadata?.readingAccount || reading.usageMetadata?.attemptedAccount) {
    return reading
  }
  const slot = {
    accountId: attributed.accountId,
    runtime: target.runtime,
    wslDistro: target.runtime === 'wsl' ? (target.wslDistro ?? null) : null
  }
  return {
    ...reading,
    usageMetadata: {
      ...reading.usageMetadata,
      ...(reading.status === 'ok' ? { readingAccount: slot } : { attemptedAccount: slot })
    }
  }
}

type HostAgentInventory = { agents: TuiAgent[]; unknownAgents?: TuiAgent[] }

function accountAgentInventory(result: HostAgentInventory | null): AccountAgentInventory {
  // Older hosts omit inconclusive probes, so an empty list alone cannot prove absence.
  if (!Array.isArray(result?.agents) || !Array.isArray(result.unknownAgents)) {
    return null
  }
  const ids = [...result.agents, ...result.unknownAgents]
  return ids.every((id) => typeof id === 'string' && id.length > 0) ? new Set(ids) : null
}

export function useAccountsPaneRoster(scopeEnvironmentId: string | null) {
  const [rosterRevision, reloadRoster] = useReducer((revision: number) => revision + 1, 0)
  const [agentInventory, setAgentInventory] = useState<AccountAgentInventory>('checking')
  const [inventoryRevision, refreshAgentInventory] = useReducer(
    (revision: number) => revision + 1,
    0
  )
  const [rosterFailed, setRosterFailed] = useState(false)
  const [ownerCodexAccounts, setCodexAccounts] =
    useState<CodexRateLimitAccountsState>(emptyCodexAccountsState)
  const [codexAccountsLoaded, setCodexAccountsLoaded] = useState(false)
  const [claudeAccountsLoaded, setClaudeAccountsLoaded] = useState(false)
  const [ownerClaudeAccounts, setClaudeAccounts] =
    useState<ClaudeRateLimitAccountsState>(emptyClaudeAccountsState)
  // A remote host's usage comes only from its own stream; this desktop's polls describe other logins.
  const [ownerUsage, setOwnerUsage] = useState<{
    environmentId: string
    rateLimits: RateLimitState | null
  } | null>(null)
  const [localTargetUsage, setLocalTargetUsage] = useState<LocalTargetUsageState>({
    claude: null,
    codex: null
  })

  useEffect(() => {
    window.addEventListener('focus', refreshAgentInventory)
    return () => window.removeEventListener('focus', refreshAgentInventory)
  }, [])

  useEffect(() => {
    const owner = runtimeTargetForOwnerEnvironment(scopeEnvironmentId)
    const controller = new AbortController()
    const options = { background: true, signal: controller.signal }
    void callRuntimeRpc<HostAgentInventory>(owner, 'preflight.installedAgents', {}, options)
      .catch(() => null)
      .then((result) => {
        if (!controller.signal.aborted) {
          setAgentInventory(accountAgentInventory(result))
        }
      })
    return () => controller.abort()
  }, [scopeEnvironmentId, rosterRevision, inventoryRevision])

  useEffect(() => {
    const owner = runtimeTargetForOwnerEnvironment(scopeEnvironmentId)
    // Keep remote watchers open for streamed usage after the initial snapshot; local watchers resolve once.
    const watcher = watchProviderAccounts(owner, {
      onSnapshot: (snapshot) => {
        setRosterFailed(Boolean(snapshot.failedProviders?.length))
        // Failed-provider rosters are substituted empty data; retain prior state and keep the loaded gate shut.
        if (!snapshot.failedProviders?.includes('codex')) {
          setCodexAccounts(snapshot.codex)
          setCodexAccountsLoaded(true)
        }
        if (!snapshot.failedProviders?.includes('claude')) {
          setClaudeAccounts(snapshot.claude)
          setClaudeAccountsLoaded(true)
        }
        if (scopeEnvironmentId) {
          setOwnerUsage({ environmentId: scopeEnvironmentId, rateLimits: snapshot.rateLimits })
        }
      },
      onClosedAfterSnapshot: () => {
        if (scopeEnvironmentId) {
          setOwnerUsage({ environmentId: scopeEnvironmentId, rateLimits: null })
        }
      },
      onError: (error) => {
        setRosterFailed(true)
        if (scopeEnvironmentId) {
          setOwnerUsage({ environmentId: scopeEnvironmentId, rateLimits: null })
        }
        toast.error(
          translate(
            'auto.components.settings.AccountsPane.loadAccountsFailed',
            'Could not load provider accounts.'
          ),
          { description: String((error as Error)?.message ?? error) }
        )
      }
    })
    return () => watcher.close()
  }, [scopeEnvironmentId, rosterRevision])

  const applyRemoteUsageSnapshot = (
    environmentId: string,
    provider: RemoteMergedUsageProvider,
    rateLimits: RateLimitState | null
  ): void => {
    if (scopeEnvironmentId !== environmentId || !rateLimits) {
      return
    }
    setOwnerUsage((current) => {
      const base = current?.environmentId === environmentId ? current.rateLimits : null
      return {
        environmentId,
        rateLimits: mergeRemoteProviderUsage(base, provider, rateLimits)
      }
    })
  }

  const applyLocalTargetUsage = (
    provider: 'claude' | 'codex',
    reading: ProviderRateLimits
  ): void => {
    setLocalTargetUsage((current) => applyLocalTargetReading(current, provider, reading))
  }

  return {
    agentInventory,
    refreshAgentInventory,
    ownerCodexAccounts,
    setCodexAccounts,
    codexAccountsLoaded,
    setCodexAccountsLoaded,
    ownerClaudeAccounts,
    claudeAccountsLoaded,
    setClaudeAccountsLoaded,
    setClaudeAccounts,
    ownerUsage,
    localTargetUsage,
    applyRemoteUsageSnapshot,
    applyLocalTargetUsage,
    rosterFailed,
    reloadRoster: () => {
      setRosterFailed(false)
      reloadRoster()
    }
  }
}
