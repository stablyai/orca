import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ClaudeManagedAccount } from '../../../../../shared/agent-accounts/managed-account-types'
import {
  hasSwitchDestination,
  switchDestinationBlock
} from '../../../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '../../../../../shared/settings/paused-accounts'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import {
  isAutomaticSwitchingOn,
  switchProviderForAgent,
  type AutomaticSwitchPreferences
} from '#shared/settings/automatic-account-switching'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID } from '../../settings/chat/native-chat-usage-limit-continue-setting-target'

// Signed-in host Claude account ids, or none when fewer than two are proven.
type ClaudeSignedInIds = readonly { id: string }[]
const NO_CLAUDE_IDS: ClaudeSignedInIds = []
const localClaudeCache = new WeakMap<readonly ClaudeManagedAccount[], ClaudeSignedInIds>()
let pendingClaude: {
  roster: readonly ClaudeManagedAccount[]
  promise: Promise<ClaudeSignedInIds>
} | null = null

export const isAutomaticAccountSwitchProvider = (
  agent: string
): agent is AutomaticAccountSwitchProvider =>
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((entry) => entry === agent)

const hasTwo = <T>(items: readonly T[] | null | undefined, match: (item: T) => boolean): boolean =>
  (items ?? []).filter(match).length >= 2

const isSignedInHostClaude = (a: { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }) =>
  a.managedAuthRuntime !== 'wsl' && !a.needsSignIn

const hasTwoClaude = (
  accounts: readonly { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }[] | undefined
) => hasTwo(accounts, isSignedInHostClaude)

function readLocalClaudeSwitchableEvidence(
  roster: readonly ClaudeManagedAccount[]
): Promise<ClaudeSignedInIds> {
  if (!hasTwoClaude(roster)) {
    return Promise.resolve(NO_CLAUDE_IDS)
  }
  const cached = localClaudeCache.get(roster)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }
  if (pendingClaude?.roster === roster) {
    return pendingClaude.promise
  }
  const promise = window.api.claudeAccounts.list().then((state) => {
    const signedIn = state.accounts.filter(isSignedInHostClaude).map(({ id }) => ({ id }))
    const ids = signedIn.length >= 2 ? signedIn : NO_CLAUDE_IDS
    localClaudeCache.set(roster, ids)
    return ids
  })
  const entry = { roster, promise }
  pendingClaude = entry
  void promise
    .finally(() => {
      if (pendingClaude === entry) {
        pendingClaude = null
      }
    })
    .catch(() => undefined)
  return promise
}

/** Whether another saved account can take over on this host. */
export function useLocalSwitchableAccountEvidence({
  enabled,
  provider
}: {
  enabled: boolean
  provider: AutomaticAccountSwitchProvider | null
}): boolean {
  const claude = useAppStoreKey('settings', (settings) =>
    enabled && provider === 'claude' ? settings?.claudeManagedAccounts : undefined
  )
  const codex = useAppStoreKey('settings', (settings) =>
    enabled && provider === 'codex' ? settings?.codexManagedAccounts : undefined
  )
  const rates = useAppStoreKey('rateLimits', (rateLimits) =>
    enabled && provider === 'antigravity' ? rateLimits : null
  )
  const paused = useAppStoreKey('settings', (settings) =>
    enabled && provider ? settings?.pausedAccounts?.[provider] : undefined
  )
  const activeId = useAppStoreKey('settings', (settings) =>
    !enabled
      ? null
      : provider === 'claude'
        ? (settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings?.activeClaudeManagedAccountId ??
          null)
        : provider === 'codex'
          ? (settings?.activeCodexManagedAccountIdsByRuntime?.host ??
            settings?.activeCodexManagedAccountId ??
            null)
          : null
  )
  const [loaded, setLoaded] = useState<{
    roster: readonly ClaudeManagedAccount[]
    ids: ClaudeSignedInIds
  } | null>(null)
  const cached =
    enabled && provider === 'claude' && claude ? localClaudeCache.get(claude) : undefined
  const shouldFetch =
    enabled &&
    provider === 'claude' &&
    cached === undefined &&
    claude !== undefined &&
    hasTwoClaude(claude)

  useEffect(() => {
    if (!shouldFetch || !claude) {
      return
    }
    let cancelled = false
    void readLocalClaudeSwitchableEvidence(claude)
      .then((ids) => {
        if (!cancelled) {
          setLoaded({ roster: claude, ids })
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [shouldFetch, claude])

  if (!enabled || !provider) {
    return false
  }
  const pausedIds = readPausedAccountIds({ pausedAccounts: { [provider]: paused } }, provider)
  if (provider === 'antigravity') {
    const accounts = rates?.antigravityAccounts ?? []
    return (
      rates != null &&
      rates.antigravityTarget?.runtime !== 'wsl' &&
      !rates.antigravity?.usageMetadata?.unverifiableOwner &&
      accounts.length >= 2 &&
      hasSwitchDestination(
        accounts.map((a) => ({ id: a.accountId })),
        (accounts.find((a) => a.selected) ?? accounts.find((a) => a.active))?.accountId,
        pausedIds
      )
    )
  }
  if (provider === 'codex') {
    // System default is a source, but never a saved destination.
    if (activeId !== null) {
      const source = codex?.find((a) => a.id === activeId)
      if (!source || switchDestinationBlock(source, pausedIds) === 'other-runtime') {
        return false
      }
    }
    return hasSwitchDestination(codex ?? [], activeId, pausedIds)
  }
  const ids = cached ?? (loaded !== null && loaded.roster === claude ? loaded.ids : NO_CLAUDE_IDS)
  return ids.length >= 2 && hasSwitchDestination(ids, activeId, pausedIds)
}

/** Whether Orca will send the continue itself at the reset, as a usage-limit row shows it. */
export type NativeChatUsageLimitAutoContinueState =
  | { kind: 'off'; resume?: () => void; resumeDisabled?: boolean }
  | {
      kind: 'scheduled'
      resetsAt: number
      cancel: () => void
      cancelDisabled?: boolean
      resume?: () => void
      resumeDisabled?: boolean
    }
  | { kind: 'cancelled'; resume?: () => void; resumeDisabled?: boolean }

export function openUsageLimitContinueSetting(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'chat',
    repoId: null,
    // Only this machine's chats link here, whatever host the Settings picker last showed.
    hostScope: { kind: 'local' },
    sectionId: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID
  })
  openSettingsPage()
}

/** Turns the setting on in place; the host re-reads it and schedules the chat. */
export function turnOnUsageLimitAutoContinue(): void {
  void useAppStore.getState().updateSettings({ nativeChatAutoContinueAfterUsageLimit: true })
}

async function saveSetting(
  patch: AutomaticSwitchPreferences & { nativeChatAutoContinueAfterUsageLimit?: boolean },
  key: string,
  fallback: string
): Promise<boolean> {
  try {
    await useAppStore.getState().updateSettingsOrThrow(patch)
    return true
  } catch {
    toast.error(translate(key, fallback))
    return false
  }
}

/** Turns switching on for this chat's provider, and with it the main switch when that is off. */
export function turnOnAutomaticAccountSwitching(agent?: string): Promise<boolean> {
  const provider = switchProviderForAgent(agent)
  const choices = useAppStore.getState().settings?.automaticAccountSwitchingByProvider
  return saveSetting(
    {
      automaticAccountSwitching: true,
      ...(provider && choices?.[provider] === false
        ? { automaticAccountSwitchingByProvider: { [provider]: true } }
        : {})
    },
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
}

/** Continues at the reset instead of switching. Only this chat's provider stops switching. */
export function selectResumeOnUsageReset(agent?: string): Promise<boolean> {
  const provider = switchProviderForAgent(agent)
  return saveSetting(
    {
      nativeChatAutoContinueAfterUsageLimit: true,
      ...(!isAutomaticSwitchingOn(useAppStore.getState().settings, agent)
        ? {}
        : provider
          ? { automaticAccountSwitchingByProvider: { [provider]: false } }
          : { automaticAccountSwitching: false })
    },
    'components.native-chat.usageLimitAutoContinue.resumeFailed',
    "Couldn't re-enable automatic continuation. Try again."
  )
}
