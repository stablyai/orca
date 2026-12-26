import type { Dispatch, SetStateAction } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { getProviderAccountsOwnerKey } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import {
  markLiveCodexSessionsForRestart,
  resolveCodexRestartPromptAccountLabel
} from '@/lib/agent-session/accounts/codex/codex-session-restart'
import {
  getProviderAccountActiveIdForView,
  getProviderAccountRuntime,
  type ProviderAccountRuntimeView
} from '../../provider-accounts/provider-account-visibility'
import type {
  ProviderAccountAction,
  ClaudeAccountActionRunner,
  CodexAccountActionRunner
} from './accounts-pane-types'
import type { LocalAccountRuntime } from '../../../lib/provider-accounts/account-runtime-label'
import * as errors from '@/lib/provider-accounts/provider-account-action-errors'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'
import { createAccountRenameRunner, type AccountRenameContext } from './account-rename-runner'
import { PartialAccountUpdateError, toRuntimeList } from './accounts-pane-partial-update'

type ActionSetter = Dispatch<SetStateAction<ProviderAccountAction>>
type PaneRunners = { codex: CodexAccountActionRunner; claude: ClaudeAccountActionRunner }
type Provider = keyof PaneRunners
type Retry = (runners: PaneRunners) => Promise<void>
type Roster = { codexAccountsLoaded: boolean; claudeAccountsLoaded: boolean; rosterFailed: boolean }
const mounted = new Set<{ key: string; retry: (provider: Provider, run: Retry) => void }>()

export function createRetryTarget(key: string) {
  const waiting = new Map<Provider, Retry>()
  const active = new Set<Provider>()
  return (runners: PaneRunners, roster: Roster) => {
    const retry = (provider: Provider, run: Retry) => {
      if (active.has(provider)) {
        return
      }
      if (roster[`${provider}AccountsLoaded`]) {
        waiting.delete(provider)
        active.add(provider)
        void run(runners).finally(() => active.delete(provider))
      } else if (roster.rosterFailed) {
        waiting.delete(provider)
      } else {
        waiting.set(provider, run)
      }
    }
    const pane = { key, retry }
    mounted.add(pane)
    waiting.forEach((run, provider) => retry(provider, run))
    return () => void mounted.delete(pane)
  }
}

function showRetry(provider: Provider, owner: RuntimeClientTarget, error: unknown, run: Retry) {
  const key = getProviderAccountsOwnerKey(owner)
  const title =
    provider === 'codex'
      ? errors.getCodexAccountErrorDescription(error)
      : errors.getClaudeAccountErrorDescription(error)
  toast.error(title, {
    duration: 10_000,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('auto.store.slices.runtime.status.tryAgain', 'Try again'),
      onClick: () => [...mounted].findLast((pane) => pane.key === key)?.retry(provider, run)
    }
  })
}

function announceSetActiveAgain(account: string): void {
  toast.success(
    translate('accounts.directory.activeAgain', '{{account}} set as active again', { account })
  )
}

type SharedActionContext = {
  /** Host whose roster the action writes. */
  accountOwner: RuntimeClientTarget
  accountRuntime: LocalAccountRuntime
  isRemoteAccountScope: boolean
  fetchSettings: () => Promise<void>
  recordFeatureInteraction: (featureId: FeatureInteractionId) => void
  /** False once the pane shows a different account owner than this action targeted. */
  isCurrentAccountOwner: () => boolean
}

type CodexActionContext = SharedActionContext & {
  settings: GlobalSettings
  codexAccounts: CodexRateLimitAccountsState
  setCodexAccounts: Dispatch<SetStateAction<CodexRateLimitAccountsState>>
  setCodexAccountsLoaded: Dispatch<SetStateAction<boolean>>
  setCodexAction: ActionSetter
}

export function createCodexAccountActionRunner(
  context: CodexActionContext
): CodexAccountActionRunner {
  const { accountOwner, accountRuntime, isRemoteAccountScope } = context
  let current = context.codexAccounts
  const syncCodexAccounts = async (next: CodexRateLimitAccountsState): Promise<void> => {
    current = next
    // Scope roster updates to the shown owner; action toasts/follow-ups still belong to the original operation.
    if (context.isCurrentAccountOwner()) {
      context.setCodexAccounts(next)
      context.setCodexAccountsLoaded(true)
    }
    // Remote account mutations do not change local GlobalSettings.
    if (!isRemoteAccountScope) {
      await context.fetchSettings()
    }
  }

  const applyCodexResult = async (
    action: ProviderAccountAction,
    before: CodexRateLimitAccountsState,
    next: CodexRateLimitAccountsState,
    runtimes: readonly ProviderAccountRuntimeView[]
  ): Promise<{ promptedRestart: boolean }> => {
    await syncCodexAccounts(next)
    context.recordFeatureInteraction('codex-account-switching')
    const changed = runtimes.flatMap((runtime) => {
      const previousActiveAccountId = getProviderAccountActiveIdForView(before, runtime)
      const nextActiveAccountId = getProviderAccountActiveIdForView(next, runtime)
      const shouldPromptRestart =
        action === 'adding' ||
        (action.startsWith('select:') && previousActiveAccountId !== nextActiveAccountId) ||
        (action.startsWith('reauth:') &&
          nextActiveAccountId !== null &&
          action === `reauth:${nextActiveAccountId}`) ||
        (action.startsWith('remove:') && previousActiveAccountId !== nextActiveAccountId)
      return shouldPromptRestart ? [{ runtime, previousActiveAccountId, nextActiveAccountId }] : []
    })
    // One prompt per action: several lanes share one owner's panes, so per-lane calls would rescan and overwrite.
    const shown = changed.at(-1)
    if (!shown) {
      return { promptedRestart: false }
    }
    const { runtime, previousActiveAccountId, nextActiveAccountId } = shown
    // Find the newly created account’s concrete distro from the roster diff; the row may say WSL default and active-ID lookup becomes ambiguous across distro slots.
    const newAccounts =
      action === 'adding'
        ? next.accounts.filter(
            (account) => !before.accounts.some((prior) => prior.id === account.id)
          )
        : []
    // Require exactly one addition; unloaded prior rosters make all accounts look new, so retain the existing row fallback when ambiguous.
    const addedAccount = newAccounts.length === 1 ? newAccounts[0] : undefined
    // Lanes leaving different accounts share one prompt, so name each and claim no single launch ID.
    const previousIds = Array.from(new Set(changed.map((lane) => lane.previousActiveAccountId)))
    const mixedPrevious = previousIds.length > 1
    void markLiveCodexSessionsForRestart({
      previousAccountLabel: Array.from(
        new Set(previousIds.map((id) => resolveCodexRestartPromptAccountLabel(before.accounts, id)))
      ).join(', '),
      nextAccountLabel: resolveCodexRestartPromptAccountLabel(next.accounts, nextActiveAccountId),
      // Emails can repeat; use IDs to detect returning to the launch account.
      ...(mixedPrevious ? {} : { previousAccountId: previousActiveAccountId ?? null }),
      nextAccountId: nextActiveAccountId ?? null,
      // Only this runtime slot changed; other lanes retain their launch accounts.
      owner: accountOwner,
      target: addedAccount ? getProviderAccountRuntime(addedAccount) : runtime,
      // Clearing distro-less WSL resets every distro slot.
      clearsEveryWslDistro: action === 'select:system'
    })
    return { promptedRestart: true }
  }

  // Remote Windows combines host/WSL rows; compare the selected row’s runtime slot, not the forced host view.
  return async (action, operation, actionRuntime = accountRuntime): Promise<void> => {
    context.setCodexAction(action)
    const before = current
    try {
      const next = await operation()
      const runtimes = toRuntimeList(actionRuntime)
      const { promptedRestart } = await applyCodexResult(action, before, next, runtimes)
      const activeId = getProviderAccountActiveIdForView(next, runtimes.at(-1) ?? accountRuntime)
      if (!promptedRestart && action === `select:${activeId ?? 'system'}`) {
        announceSetActiveAgain(resolveCodexRestartPromptAccountLabel(next.accounts, activeId))
      }
    } catch (failure) {
      // Lanes that applied before a later one failed still need their roster and restart prompts.
      if (failure instanceof PartialAccountUpdateError) {
        // The original failure still gets its toast if applying the partial result fails too.
        await applyCodexResult(action, before, failure.applied, failure.appliedLanes).catch(
          () => {}
        )
      }
      const error = failure instanceof PartialAccountUpdateError ? failure.cause : failure
      // Explicit cancellation and superseding logins are user actions, not failures.
      if (errors.isCodexAccountCancellation(error)) {
        return
      }
      if (errors.isCodexSignInClosedEarly(error)) {
        return showRetry('codex', accountOwner, error, (pane) =>
          pane.codex(action, operation, actionRuntime)
        )
      }
      toast.error(
        isRemoteAccountScope && action === 'adding'
          ? translate(
              'accounts.remoteCodexAddFailed',
              'Could not add a Codex account on {{value0}}.',
              { value0: accountRuntime.label }
            )
          : translate(
              'auto.components.settings.AccountsPane.5bf8764953',
              'Codex account update failed.'
            ),
        { description: errors.getCodexAccountErrorDescription(error) }
      )
    } finally {
      context.setCodexAction('idle')
    }
  }
}

type ClaudeActionContext = SharedActionContext & {
  claudeAccounts: ClaudeRateLimitAccountsState
  setClaudeAccounts: Dispatch<SetStateAction<ClaudeRateLimitAccountsState>>
  setClaudeAction: ActionSetter
}

export function createClaudeAccountActionRunner(
  context: ClaudeActionContext
): ClaudeAccountActionRunner {
  const { accountOwner, accountRuntime, isRemoteAccountScope } = context
  let current = context.claudeAccounts
  const syncClaudeAccounts = async (next: ClaudeRateLimitAccountsState): Promise<void> => {
    current = next
    if (context.isCurrentAccountOwner()) {
      context.setClaudeAccounts(next)
    }
    if (!isRemoteAccountScope) {
      await context.fetchSettings()
    }
  }

  return async (action, operation, actionRuntime = accountRuntime): Promise<void> => {
    context.setClaudeAction(action)
    const before = current
    const previousActiveAccountId = getProviderAccountActiveIdForView(before, actionRuntime)
    try {
      const { runningSessions, ...next } = await operation()
      await syncClaudeAccounts(next)
      context.recordFeatureInteraction('claude-account-switching')
      const nextActiveAccountId = getProviderAccountActiveIdForView(next, actionRuntime)
      const switched = previousActiveAccountId !== nextActiveAccountId
      const setActiveAgain = !switched && action === `select:${nextActiveAccountId ?? 'system'}`
      const showUpdatedToast = (): void => {
        toast.info(
          translate('auto.components.settings.AccountsPane.f921d32606', 'Claude account updated.'),
          {
            description: switched
              ? translate(
                  'accounts.claude.nextLaunch',
                  '{{value0}} → {{value1}}. The next Claude terminal you start uses it. Running Claude terminals keep their account.',
                  {
                    value0: getClaudeAccountLabel(before, previousActiveAccountId),
                    value1: getClaudeAccountLabel(next, nextActiveAccountId)
                  }
                )
              : translate(
                  'accounts.claude.added',
                  'Account added. Select it to use it for the next Claude you start.'
                )
          }
        )
      }
      // A server's report counts even when this view already showed the account it switched to.
      if (switched || runningSessions) {
        void handleRunningClaudeSessionsAfterSwitch({
          owner: accountOwner,
          target: actionRuntime,
          before: { state: before, accountId: previousActiveAccountId },
          after: { state: next, accountId: nextActiveAccountId },
          ...(runningSessions ? { hostMove: runningSessions } : {})
        }).then((outcome) => {
          if (outcome !== 'show-confirmation') {
            return
          }
          if (switched) {
            showUpdatedToast()
          } else if (setActiveAgain) {
            announceSetActiveAgain(getClaudeAccountLabel(next, nextActiveAccountId))
          }
        })
      } else if (action === 'adding') {
        showUpdatedToast()
      } else if (setActiveAgain) {
        announceSetActiveAgain(getClaudeAccountLabel(next, nextActiveAccountId))
      }
    } catch (error) {
      if (errors.isClaudeAccountCancellation(error)) {
        return
      }
      if (errors.isClaudeSignInClosedEarly(error)) {
        return showRetry('claude', accountOwner, error, (pane) =>
          pane.claude(action, operation, actionRuntime)
        )
      }
      toast.error(
        translate(
          'auto.components.settings.AccountsPane.2743cdc0af',
          'Claude account update failed.'
        ),
        { description: errors.getClaudeAccountErrorDescription(error) }
      )
    } finally {
      context.setClaudeAction('idle')
    }
  }
}

export function createAccountsPaneRunners(
  context: CodexActionContext & ClaudeActionContext & AccountRenameContext
): {
  runCodexAccountAction: CodexAccountActionRunner
  runClaudeAccountAction: ClaudeAccountActionRunner
  renameAccount: ReturnType<typeof createAccountRenameRunner>
} {
  return {
    runCodexAccountAction: createCodexAccountActionRunner(context),
    runClaudeAccountAction: createClaudeAccountActionRunner(context),
    renameAccount: createAccountRenameRunner(context)
  }
}
