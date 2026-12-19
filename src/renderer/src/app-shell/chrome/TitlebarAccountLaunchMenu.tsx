import { useCallback, useMemo, useState } from 'react'
import { useProviderAccountList } from '../../components/status-bar/accounts/use-provider-account-list'
import { useClaudeSwitcherState } from '../../components/status-bar/accounts/use-claude-switcher-state'
import {
  toastClaudeSwitchFailure,
  useOpenClaudeAccountSettings
} from '../../components/status-bar/accounts/claude-account-card-sign-in'
import {
  buildClaudeStatusSwitchGroups,
  getClaudeStatusActiveId,
  getClaudeStatusRuntimeKey,
  normalizeClaudeStatusRuntimeTarget,
  resolveClaudeStatusAccountState
} from '../../components/status-bar/accounts/status-bar-claude-accounts'
import type { CodexStatusRuntimeTarget } from '../../components/status-bar/accounts/status-bar-runtime-targets'
import { handleRunningClaudeSessionsAfterSwitchLazily } from '@/lib/provider-accounts/claude-account-switch-prompt'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { captureAgentTabLaunchContext } from '@/lib/agent-session/launch/pane/agent-tab-launch-context'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveAccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { emptyClaudeAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { appStoreActions } from '@/store/actions'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { TitlebarAccountLaunchItems } from './TitlebarAccountLaunchItems'

const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()

/** Selects a Claude account, then opens a session that inherits it. */
export function TitlebarAccountLaunchMenu(): React.JSX.Element | null {
  const worktreeId = useAppStoreKey('activeWorktreeId', (id) => id)
  const worktreePath = useWorktreeById(worktreeId)?.path
  // SSH sessions don't receive this desktop's account selection.
  const isSsh = useAppStoreFields(workspaceOwnerKeys, (state) =>
    Boolean(getConnectionIdFromState(state, worktreeId))
  )
  const environmentId = useAppStoreFields(workspaceOwnerKeys, (state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments', (environments) => environments)
  const owner = useMemo(
    () =>
      resolveAccountOwner(
        environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
        runtimeEnvironments
      ),
    [environmentId, runtimeEnvironments]
  )
  const ownerEnvironmentId = owner.target.kind === 'environment' ? owner.target.environmentId : null
  const { accountSettings, claudeAccountSyncKey } = useClaudeSwitcherState(
    undefined,
    ownerEnvironmentId
  )
  const { accounts, setAccounts, loadAccounts, mountedRef } = useProviderAccountList(
    'claude',
    owner.target,
    claudeAccountSyncKey,
    EMPTY_CLAUDE_ACCOUNTS,
    !isSsh
  )
  const openAccountSettings = useOpenClaudeAccountSettings(owner.target, false)
  const [isLaunching, setIsLaunching] = useState(false)
  const accountState = resolveClaudeStatusAccountState(
    accountSettings,
    accounts,
    ownerEnvironmentId
  )
  const wslDistro =
    owner.wslHostDistro ?? (worktreePath ? parseWslUncPath(worktreePath)?.distro : undefined)
  const currentTarget: CodexStatusRuntimeTarget = wslDistro
    ? { runtime: 'wsl', wslDistro }
    : { runtime: 'host', wslDistro: null }
  const targetKey = getClaudeStatusRuntimeKey(
    normalizeClaudeStatusRuntimeTarget(accountState, currentTarget)
  )
  const group = buildClaudeStatusSwitchGroups(accountState, currentTarget, {
    fallbackWslDistro: null,
    includeFallbackWsl: false
  }).find((candidate) => candidate.key === targetKey)

  const reload = useCallback((): void => {
    void loadAccounts().catch((error) => console.error('Failed to load Claude accounts:', error))
  }, [loadAccounts])

  if (isSsh || !worktreeId || !group || accounts.accounts.length === 0) {
    return null
  }

  const launch = async (accountId: string | null): Promise<void> => {
    const target = group.runtimeTarget
    const previousId = getClaudeStatusActiveId(accountState, target) ?? null
    // Captured before awaiting so a worktree switch can't redirect the new tab.
    const { groupId, focusIntent } = captureAgentTabLaunchContext(worktreeId)
    setIsLaunching(true)
    try {
      if (accountId !== previousId) {
        const { runningSessions, ...next } = await selectClaudeProviderAccount(owner.target, {
          accountId,
          runtime: target.runtime,
          wslDistro: target.wslDistro
        })
        appStoreActions.recordFeatureInteraction('claude-account-switching')
        if (mountedRef.current) {
          setAccounts(next)
        }
        if (!ownerEnvironmentId) {
          await appStoreActions.fetchSettings()
        }
        handleRunningClaudeSessionsAfterSwitchLazily({
          owner: owner.target,
          target,
          before: { state: accountState, accountId: previousId },
          after: { state: next, accountId: getClaudeStatusActiveId(next, target) ?? null },
          ...(runningSessions ? { hostMove: runningSessions } : {})
        })
      }
      launchAgentInNewTabWithOutcome({
        requestId: createNonSecureContextUuid(),
        focusIntent,
        agent: 'claude',
        worktreeId,
        groupId,
        launchSource: 'tab_bar_quick_launch'
      })
    } catch (error) {
      console.error('Failed to launch on Claude account:', error)
      toastClaudeSwitchFailure(error, openAccountSettings)
    }
  }

  return (
    <TitlebarAccountLaunchItems
      accountChoices={group.targets}
      disabled={isLaunching}
      onOpen={reload}
      onLaunch={(accountId) =>
        void launch(accountId).finally(() => mountedRef.current && setIsLaunching(false))
      }
    />
  )
}
