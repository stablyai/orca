import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { toast } from 'sonner'
import type { CodexRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import type { AppState } from '../../../store/types'
import { translate } from '@/i18n/i18n'
import { uncodedFailureToastText } from '@/runtime/errors/ipc-error'
import {
  markLiveCodexSessionsForRestart,
  resolveCodexRestartPromptAccountLabel
} from '@/lib/agent-session/accounts/codex/codex-session-restart'
import { getRuntimeSentenceLabel } from '@/lib/provider-accounts/account-runtime-label'
import {
  getCodexAccountErrorDescription,
  isCodexAccountCancellation
} from '@/lib/provider-accounts/provider-account-action-errors'
import { beginSignInAttempt } from '@/lib/provider-accounts/sign-in-retry-toast'
import { getCodexStatusActiveId } from './status-bar-codex-accounts'
import {
  getCodexStatusRuntimeLabel,
  type CodexStatusRuntimeTarget
} from './status-bar-runtime-targets'

type CodexSignInActionDependencies = {
  accountState: CodexRateLimitAccountsState
  menuOpenRef: MutableRefObject<boolean>
  fetchInactiveCodexAccountUsage: AppState['fetchInactiveCodexAccountUsage']
  fetchSettings: AppState['fetchSettings']
  isSwitching: boolean
  mountedRef: MutableRefObject<boolean>
  /** False once the account owner changes; gates work for the old owner's menu. */
  ownerMountedRef: MutableRefObject<boolean>
  reauthenticatingAccountId: string | null
  recordFeatureInteraction: AppState['recordFeatureInteraction']
  setAccounts: (next: CodexRateLimitAccountsState) => void
  setReauthenticatingAccountId: Dispatch<SetStateAction<string | null>>
}

export async function signInCodexAccount(
  accountId: string,
  target: CodexStatusRuntimeTarget,
  dependencies: CodexSignInActionDependencies
): Promise<void> {
  const {
    accountState,
    menuOpenRef,
    fetchInactiveCodexAccountUsage,
    fetchSettings,
    isSwitching,
    mountedRef,
    ownerMountedRef,
    reauthenticatingAccountId,
    recordFeatureInteraction,
    setAccounts,
    setReauthenticatingAccountId
  } = dependencies
  if (isSwitching || reauthenticatingAccountId !== null) {
    return
  }
  beginSignInAttempt('codex')
  const previousActiveAccountId = getCodexStatusActiveId(accountState, target)
  // Why: the result can land after the user moved to another runtime, so the toast names its own.
  const runtimeLabel = getRuntimeSentenceLabel({
    runtime: target.runtime,
    label: getCodexStatusRuntimeLabel(target)
  })
  setReauthenticatingAccountId(accountId)
  try {
    const next = await window.api.codexAccounts.reauthenticate({
      accountId,
      // Activate a newly signed-in account only if selection remains empty; main preserves an existing selection.
      activateIfSelectionWasEmpty: true
    })
    recordFeatureInteraction('codex-account-switching')
    if (mountedRef.current) {
      setAccounts(next)
    }
    await fetchSettings()
    const nextActiveAccountId = getCodexStatusActiveId(next, target)
    if (previousActiveAccountId !== nextActiveAccountId) {
      // A changed active login needs the same pane-restart prompt as an explicit account switch.
      await markLiveCodexSessionsForRestart({
        previousAccountLabel: resolveCodexRestartPromptAccountLabel(
          accountState.accounts,
          previousActiveAccountId
        ),
        nextAccountLabel: resolveCodexRestartPromptAccountLabel(next.accounts, nextActiveAccountId),
        resolvePreviousAccountLabel: (launchAccountId) =>
          resolveCodexRestartPromptAccountLabel(
            accountState.accounts,
            launchAccountId,
            next.accounts
          ),
        previousAccountId: previousActiveAccountId ?? null,
        nextAccountId: nextActiveAccountId ?? null,
        // Why: reauthenticate is local IPC, so only this computer's panes changed.
        owner: { kind: 'local' },
        target
      })
    } else if (ownerMountedRef.current && menuOpenRef.current) {
      await fetchInactiveCodexAccountUsage()
    }
    toast.success(
      translate(
        'auto.components.status.bar.StatusBar.codexSignInSuccessOnRuntime',
        'Signed in to Codex on {{runtime}}',
        { runtime: runtimeLabel }
      )
    )
  } catch (error) {
    if (isCodexAccountCancellation(error)) {
      return
    }
    console.error('Failed to re-authenticate Codex account from status bar:', error)
    toast.error(
      ...uncodedFailureToastText(
        translate(
          'auto.components.status.bar.StatusBar.codexSignInFailedOnRuntime',
          'Codex sign-in failed on {{runtime}}.',
          { runtime: runtimeLabel }
        ),
        getCodexAccountErrorDescription(error)
      )
    )
  } finally {
    if (mountedRef.current) {
      setReauthenticatingAccountId(null)
    }
  }
}
