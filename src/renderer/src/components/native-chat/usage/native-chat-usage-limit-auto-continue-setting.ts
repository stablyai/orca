import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ClaudeManagedAccount } from '../../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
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

function hasTwo<T>(items: readonly T[] | null | undefined, match: (item: T) => boolean): boolean {
  let count = 0
  for (const item of items ?? []) {
    if (match(item) && ++count >= 2) {
      return true
    }
  }
  return false
}

const hasMultipleSwitchableClaudeAccounts = (
  accounts:
    | readonly { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }[]
    | null
    | undefined
): boolean => hasTwo(accounts, (a) => a.managedAuthRuntime !== 'wsl' && !a.needsSignIn)

const hasMultipleSwitchableCodexAccounts = (
  accounts: readonly { managedHomeRuntime?: 'host' | 'wsl' }[] | null | undefined
): boolean => hasTwo(accounts, (a) => a.managedHomeRuntime !== 'wsl')

function hasMultipleSwitchableAntigravityFromRateLimits(
  rateLimits:
    | Pick<RateLimitState, 'antigravity' | 'antigravityTarget' | 'antigravityAccounts'>
    | null
    | undefined
): boolean {
  return (
    rateLimits != null &&
    rateLimits.antigravityTarget?.runtime !== 'wsl' &&
    !rateLimits.antigravity?.usageMetadata?.unverifiableOwner &&
    (rateLimits.antigravityAccounts?.length ?? 0) >= 2
  )
}

function readLocalClaudeSwitchableEvidence(
  roster: readonly ClaudeManagedAccount[]
): Promise<boolean> {
  if (!hasMultipleSwitchableClaudeAccounts(roster)) {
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
    const proven = hasMultipleSwitchableClaudeAccounts(state.accounts)
    localClaudeCache.set(roster, proven)
    return proven
  })
  const entry = { roster, promise }
  pendingClaude = entry
  const clear = (): void => {
    if (pendingClaude === entry) {
      pendingClaude = null
    }
  }
  void promise.then(clear, clear)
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
  const localClaudeAccounts = useAppStore((s) =>
    enabled && provider === 'claude' ? s.settings?.claudeManagedAccounts : undefined
  )
  const localCodexAccounts = useAppStore((s) =>
    enabled && provider === 'codex' ? s.settings?.codexManagedAccounts : undefined
  )
  const localRateLimits = useAppStore((s) =>
    enabled && provider === 'antigravity' ? s.rateLimits : null
  )
  const [loadedClaude, setLoadedClaude] = useState<{
    roster: readonly ClaudeManagedAccount[]
    proven: boolean
  } | null>(null)

  const cachedLocalClaude =
    enabled && provider === 'claude' && localClaudeAccounts
      ? localClaudeCache.get(localClaudeAccounts)
      : undefined
  const shouldFetchLocalClaude =
    enabled &&
    provider === 'claude' &&
    cachedLocalClaude === undefined &&
    localClaudeAccounts !== undefined &&
    hasMultipleSwitchableClaudeAccounts(localClaudeAccounts)

  useEffect(() => {
    if (!shouldFetchLocalClaude || !localClaudeAccounts) {
      return
    }
    let cancelled = false
    void readLocalClaudeSwitchableEvidence(localClaudeAccounts)
      .then((proven) => {
        if (!cancelled) {
          setLoadedClaude({ roster: localClaudeAccounts, proven })
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [shouldFetchLocalClaude, localClaudeAccounts])

  if (!enabled || !provider) {
    return false
  }
  if (provider === 'antigravity') {
    return hasMultipleSwitchableAntigravityFromRateLimits(localRateLimits)
  }
  if (provider === 'codex') {
    return hasMultipleSwitchableCodexAccounts(localCodexAccounts)
  }
  return cachedLocalClaude !== undefined
    ? cachedLocalClaude
    : loadedClaude !== null && loadedClaude.roster === localClaudeAccounts && loadedClaude.proven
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

/** Turns automatic account switching on globally; switching implies continuing after a usage limit. */
export async function turnOnAutomaticAccountSwitching(): Promise<boolean> {
  try {
    await useAppStore.getState().updateSettingsOrThrow({ automaticAccountSwitching: true })
    return true
  } catch {
    toast.error(
      translate('accounts.automaticSwitch.saveFailed', 'Could not save automatic account switching')
    )
    return false
  }
}

/** Selects waiting for the usage reset globally, turning automatic account switching off. */
export async function selectResumeOnUsageReset(): Promise<boolean> {
  try {
    await useAppStore.getState().updateSettingsOrThrow({
      nativeChatAutoContinueAfterUsageLimit: true,
      automaticAccountSwitching: false
    })
    return true
  } catch {
    toast.error(
      translate(
        'components.native-chat.usageLimitAutoContinue.resumeFailed',
        "Couldn't re-enable automatic continuation. Try again."
      )
    )
    return false
  }
}
