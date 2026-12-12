import { useState } from 'react'
import type { ClaudeRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { ChatAccountAction } from './ProviderAccountChatButton'
import type { CodexStatusRuntimeTarget } from './status-bar-runtime-targets'
import { getClaudeStatusActiveId } from './status-bar-claude-accounts'
import { runWithFinally } from '@/lib/run-with-finally'
import { getClaudeAccountErrorDescription } from '../../../lib/provider-accounts/provider-account-action-errors'
import { toast } from 'sonner'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'

export function useClaudeAccountSelection(
  accountState: ClaudeRateLimitAccountsState,
  runtimeTarget: RuntimeClientTarget,
  chatAction: ChatAccountAction | undefined,
  mountedRef: { current: boolean },
  setAccounts: (next: ClaudeRateLimitAccountsState) => void
) {
  const t = useTranslate()
  const [isSwitching, setIsSwitching] = useState(false)
  const { fetchSettings, recordFeatureInteraction } = appStoreActions
  const hasActiveRuntimeEnvironment = runtimeTargetEnvironmentId(runtimeTarget) !== null
  const handleSelectAccount = async (
    accountId: string | null,
    target: CodexStatusRuntimeTarget
  ): Promise<'switched' | void> => {
    if (isSwitching) {
      return
    }
    const previousActiveAccountId = getClaudeStatusActiveId(accountState, target)
    setIsSwitching(true)
    return runWithFinally(
      async () => {
        try {
          if (chatAction && !(await chatAction.canSwitch())) {
            toast.error(
              t(
                'components.native-chat.usageLimitActions.accountUnavailable',
                'This chat cannot move to another account. Hand it off to another agent instead.'
              )
            )
            return
          }
          const { runningSessions, ...next } = await selectClaudeProviderAccount(runtimeTarget, {
            accountId,
            runtime: target.runtime,
            wslDistro: target.wslDistro
          })
          recordFeatureInteraction('claude-account-switching')
          if (mountedRef.current) {
            setAccounts(next)
          }
          // Why: remote selections live on the server; local GlobalSettings are untouched, so refetching is pure churn.
          if (!hasActiveRuntimeEnvironment) {
            await fetchSettings()
          }
          const nextActiveAccountId = getClaudeStatusActiveId(next, target)
          if (runningSessions || (!chatAction && previousActiveAccountId !== nextActiveAccountId)) {
            void handleRunningClaudeSessionsAfterSwitch({
              owner: runtimeTarget,
              target,
              before: { state: accountState, accountId: previousActiveAccountId ?? null },
              after: { state: next, accountId: nextActiveAccountId ?? null },
              ...(runningSessions ? { hostMove: runningSessions } : {})
            })
          }
          return 'switched' as const
        } catch (error) {
          console.error('Failed to switch Claude account from status bar:', error)
          toast.error(
            t('auto.components.settings.AccountsPane.2743cdc0af', 'Claude account update failed.'),
            { description: getClaudeAccountErrorDescription(error) }
          )
          return undefined
        }
      },
      () => {
        if (mountedRef.current) {
          setIsSwitching(false)
        }
      }
    )
  }

  return { isSwitching, handleSelectAccount }
}
