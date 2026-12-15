import type { ClaudeAccountBinding } from '../../../../../../shared/agent-accounts/claude/claude-account-binding'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { attributedClaudeAccountReading } from '@/components/native-chat/composer/controls/native-chat-claude-account-usage'
import { useTranslate } from '@/i18n/use-translate'
import {
  claudeBindingLabel,
  hostClaudeAccounts,
  inheritedClaudeAccountGroupName
} from '@/components/settings/repository/claude-account/claude-account-binding-options'

export type ProjectGroupClaudeAccount = {
  binding: ClaudeAccountBinding | undefined
  /** Null for an unbound group. */
  label: string | null
  /** Only saved accounts have a reading; a folder binding never does. */
  usage: ProviderRateLimits | null
  /** The nearest parent group whose account an unbound group's projects run on. */
  inheritedFrom: string | null
}

/** A saved account's last reading, only one taken for that account: during a switch the live
 *  meter may still hold the previous account's. */
export function claudeAccountUsage(
  rateLimits: RateLimitState,
  settings: Pick<
    GlobalSettings,
    'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'
  > | null,
  accountId: string
): ProviderRateLimits | null {
  return attributedClaudeAccountReading(rateLimits, settings, accountId).reading
}

/** Null for a group on another host: its bindings name that host's folders and accounts. */
export function useProjectGroupClaudeAccount(
  groupId: string,
  hostId: ExecutionHostId | undefined
): ProjectGroupClaudeAccount | null {
  const t = useTranslate()
  const group = useAppStoreKey('projectGroups', (projectGroups) =>
    projectGroups.find(
      (candidate) =>
        candidate.id === groupId && (!hostId || getRepoExecutionHostId(candidate) === hostId)
    )
  )
  const inheritedFrom = useAppStoreKey('projectGroups', (projectGroups) =>
    inheritedClaudeAccountGroupName(projectGroups, groupId)
  )
  const settings = useAppStoreKey('settings')
  const rateLimits = useAppStoreKey('rateLimits')
  if (!group || getRepoExecutionHostId(group) !== 'local') {
    return null
  }
  const binding = group.claudeAccount
  if (!binding) {
    return { binding, label: null, usage: null, inheritedFrom }
  }
  return {
    binding,
    label: claudeBindingLabel(
      binding,
      hostClaudeAccounts(settings),
      settings?.managedAccountDisplayNames,
      t
    ),
    usage:
      binding.kind === 'managed'
        ? claudeAccountUsage(rateLimits, settings, binding.accountId)
        : null,
    inheritedFrom
  }
}
