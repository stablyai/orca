import type { Dispatch, SetStateAction } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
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
import {
  getClaudeAccountErrorDescription,
  getCodexAccountErrorDescription,
  isClaudeAccountCancellation,
  isClaudeSignInClosedEarly,
  isCodexAccountCancellation,
  isCodexSignInClosedEarly
} from '../../../lib/provider-accounts/provider-account-action-errors'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'
import { createAccountRenameRunner, type AccountRenameContext } from './account-rename-runner'
import { PartialAccountUpdateError, toRuntimeList } from './accounts-pane-partial-update'

type ActionSetter = Dispatch<SetStateAction<ProviderAccountAction>>
type TrackerState<T> = { inFlight: boolean; rosters: Map<string, T> }

function createProviderActionTracker<T>() {
  const pendingOwners = new Set<string>()
  const map = new WeakMap<ActionSetter, TrackerState<T>>()
  return (setAction: ActionSetter, owner: RuntimeClientTarget, current: T) => {
    const key = owner.kind === 'local' ? 'local' : `environment:${owner.environmentId}`
    const state = map.get(setAction) ?? { inFlight: false, rosters: new Map<string, T>() }
    map.set(setAction, state)
    state.rosters.set(key, current)
    return {
      write: (next: T) => state.rosters.set(key, next),
      begin: (action: ProviderAccountAction): T | null => {
        if (state.inFlight || pendingOwners.has(key)) {
          return null
        }
        pendingOwners.add(key)
        state.inFlight = true
        setAction(action)
        return state.rosters.get(key) ?? current
      },
      end: () => {
        pendingOwners.delete(key)
        state.inFlight = false
        setAction('idle')
      }
    }
  }
}

const trackCodex = createProviderActionTracker<CodexRateLimitAccountsState>()
const trackClaude = createProviderActionTracker<ClaudeRateLimitAccountsState>()
const toastSignInClosedEarly = (title: string, onRetry: () => void): void => {
  const label = translate('auto.store.slices.runtime.status.tryAgain', 'Try again')
  toast.error(title, {
    duration: 10_000,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: { label, onClick: onRetry }
  })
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
  const tracker = trackCodex(context.setCodexAction, accountOwner, context.codexAccounts)
  const syncCodexAccounts = async (next: CodexRateLimitAccountsState): Promise<void> => {
    tracker.write(next)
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
  ): Promise<void> => {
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
      return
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
  }

  // Remote Windows combines host/WSL rows; compare the selected row’s runtime slot, not the forced host view.
  const run: CodexAccountActionRunner = async (
    action,
    operation,
    actionRuntime = accountRuntime
  ): Promise<void> => {
    const before = tracker.begin(action)
    if (!before) {
      return
    }
    try {
      await applyCodexResult(action, before, await operation(), toRuntimeList(actionRuntime))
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
      if (isCodexAccountCancellation(error)) {
        return
      }
      if (isCodexSignInClosedEarly(error)) {
        return toastSignInClosedEarly(getCodexAccountErrorDescription(error), () => {
          void run(action, operation, actionRuntime)
        })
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
        { description: getCodexAccountErrorDescription(error) }
      )
    } finally {
      tracker.end()
    }
  }
  return run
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
  const tracker = trackClaude(context.setClaudeAction, accountOwner, context.claudeAccounts)
  const syncClaudeAccounts = async (next: ClaudeRateLimitAccountsState): Promise<void> => {
    tracker.write(next)
    if (context.isCurrentAccountOwner()) {
      context.setClaudeAccounts(next)
    }
    if (!isRemoteAccountScope) {
      await context.fetchSettings()
    }
  }

  const run: ClaudeAccountActionRunner = async (
    action,
    operation,
    actionRuntime = accountRuntime
  ): Promise<void> => {
    const before = tracker.begin(action)
    if (!before) {
      return
    }
    const previousActiveAccountId = getProviderAccountActiveIdForView(before, actionRuntime)
    try {
      const { runningSessions, ...next } = await operation()
      await syncClaudeAccounts(next)
      context.recordFeatureInteraction('claude-account-switching')
      const nextActiveAccountId = getProviderAccountActiveIdForView(next, actionRuntime)
      const switched = previousActiveAccountId !== nextActiveAccountId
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
          if (outcome === 'show-confirmation' && switched) {
            showUpdatedToast()
          }
        })
      } else if (action === 'adding') {
        showUpdatedToast()
      }
    } catch (error) {
      if (isClaudeAccountCancellation(error)) {
        return
      }
      if (isClaudeSignInClosedEarly(error)) {
        return toastSignInClosedEarly(getClaudeAccountErrorDescription(error), () => {
          void run(action, operation, actionRuntime)
        })
      }
      toast.error(
        translate(
          'auto.components.settings.AccountsPane.2743cdc0af',
          'Claude account update failed.'
        ),
        { description: getClaudeAccountErrorDescription(error) }
      )
    } finally {
      tracker.end()
    }
  }
  return run
}

export function createAccountsPaneRunners(
  context: CodexActionContext & ClaudeActionContext & AccountRenameContext
) {
  return {
    runCodexAccountAction: createCodexAccountActionRunner(context),
    runClaudeAccountAction: createClaudeAccountActionRunner(context),
    renameAccount: createAccountRenameRunner(context)
  }
}
