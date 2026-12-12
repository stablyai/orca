import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ClaudeManagedAccount } from '../../../../../shared/agent-accounts/managed-account-types'
import { hasSwitchDestination } from '../../../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '../../../../../shared/settings/paused-accounts'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID } from '../../settings/chat/native-chat-usage-limit-continue-setting-target'

const localClaudeCache = new WeakMap<readonly ClaudeManagedAccount[], boolean>()
let pendingClaude: { roster: readonly ClaudeManagedAccount[]; promise: Promise<boolean> } | null =
  null

export const isAutomaticAccountSwitchProvider = (
  agent: string
): agent is AutomaticAccountSwitchProvider =>
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((entry) => entry === agent)

const hasTwo = <T>(items: readonly T[] | null | undefined, match: (item: T) => boolean): boolean =>
  (items ?? []).filter(match).length >= 2

const hasTwoClaude = (
  accounts: readonly { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }[] | undefined
) => hasTwo(accounts, (a) => a.managedAuthRuntime !== 'wsl' && !a.needsSignIn)

function readLocalClaudeSwitchableEvidence(
  roster: readonly ClaudeManagedAccount[]
): Promise<boolean> {
  if (!hasTwoClaude(roster)) {
    return Promise.resolve(false)
  }
  const cached = localClaudeCache.get(roster)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }
  if (pendingClaude?.roster === roster) {
    return pendingClaude.promise
  }
  const promise = window.api.claudeAccounts.list().then((state) => {
    const proven = hasTwoClaude(state.accounts)
    localClaudeCache.set(roster, proven)
    return proven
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

/** True once local account lists prove 2+ switchable saved accounts for `provider`. */
export function useLocalSwitchableAccountEvidence({
  enabled,
  provider
}: {
  enabled: boolean
  provider: AutomaticAccountSwitchProvider | null
}): boolean {
  const claude = useAppStore((s) =>
    enabled && provider === 'claude' ? s.settings?.claudeManagedAccounts : undefined
  )
  const codex = useAppStore((s) =>
    enabled && provider === 'codex' ? s.settings?.codexManagedAccounts : undefined
  )
  const rates = useAppStore((s) => (enabled && provider === 'antigravity' ? s.rateLimits : null))
  const paused = useAppStore((s) => (enabled ? s.settings?.pausedAccounts : undefined))
  const activeId = useAppStore((s) =>
    !enabled
      ? null
      : provider === 'claude'
        ? (s.settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
          s.settings?.activeClaudeManagedAccountId ??
          null)
        : provider === 'codex'
          ? (s.settings?.activeCodexManagedAccountIdsByRuntime?.host ??
            s.settings?.activeCodexManagedAccountId ??
            null)
          : null
  )
  const [loaded, setLoaded] = useState<{
    roster: readonly ClaudeManagedAccount[]
    proven: boolean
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
      .then((proven) => {
        if (!cancelled) {
          setLoaded({ roster: claude, proven })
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
  const pausedIds = readPausedAccountIds({ pausedAccounts: paused }, provider)
  if (provider === 'antigravity') {
    const accounts = rates?.antigravityAccounts ?? []
    return (
      rates != null &&
      rates.antigravityTarget?.runtime !== 'wsl' &&
      !rates.antigravity?.usageMetadata?.unverifiableOwner &&
      accounts.length >= 2 &&
      hasSwitchDestination(
        accounts.map((a) => ({ id: a.accountId })),
        accounts.find((a) => a.selected ?? a.active)?.accountId,
        pausedIds
      )
    )
  }
  if (provider === 'codex') {
    return (
      hasTwo(codex, (a) => a.managedHomeRuntime !== 'wsl') &&
      hasSwitchDestination(codex ?? [], activeId, pausedIds)
    )
  }
  const proven =
    cached !== undefined ? cached : loaded !== null && loaded.roster === claude && loaded.proven
  return proven && hasSwitchDestination(claude ?? [], activeId, pausedIds)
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
  patch: { automaticAccountSwitching?: boolean; nativeChatAutoContinueAfterUsageLimit?: boolean },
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

export const turnOnAutomaticAccountSwitching = (): Promise<boolean> =>
  saveSetting(
    { automaticAccountSwitching: true },
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )

export const selectResumeOnUsageReset = (): Promise<boolean> =>
  saveSetting(
    { nativeChatAutoContinueAfterUsageLimit: true, automaticAccountSwitching: false },
    'components.native-chat.usageLimitAutoContinue.resumeFailed',
    "Couldn't re-enable automatic continuation. Try again."
  )
