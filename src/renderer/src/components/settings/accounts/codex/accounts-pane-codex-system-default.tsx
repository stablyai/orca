import type { Translate } from '@/i18n/use-translate'
import { selectCodexProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import {
  codexCliReadingIndicatesSignOut,
  resolveCodexCliLoginDuplicateDisplay
} from '#shared/agent-accounts/codex/codex-cli-login-duplicate'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import { normalizeProviderAccountOrder } from '#shared/agent-accounts/provider-account-order'
import { Button } from '../../../ui/button'
import { AccountTextTooltip } from '../account-cut-text'
import { AddCliLoginButton, cliLoginIsSaved, NoCliLoginButton } from '../add-cli-login'
import { AccountCard } from '../account-card'
import { SignInStepsButton } from '../account-problem'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { cliLoginHint } from '../cli-login-hint'
import { codexSystemDefaultProblem } from './codex-sign-in-again'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { getCodexSystemDefaultSubtitle, joinAccountDetails } from '../scope/accounts-pane-runtime'
import {
  clearsHiddenWslLanes,
  getSystemDefaultLanes,
  runSystemDefaultSelect,
  systemDefaultCandidates
} from '../scope/system-default-lanes'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

function systemDefaultIdentity(model: AccountsPaneSectionModel, t: Translate): string {
  return joinAccountDetails([
    cliLoginLabel('codex', t),
    model.systemCodexIdentity?.email,
    model.accountRuntime.label
  ])
}

/** "Sign in again" for the machine's own login, or "Sign in" without one, on its row and on the
 *  closed provider's. */
export function codexSystemDefaultSignIn(
  model: AccountsPaneSectionModel,
  t: Translate
): React.JSX.Element | null {
  const problem = codexSystemDefaultProblem(model, t)
  if (!problem) {
    return null
  }
  const identity = systemDefaultIdentity(model, t)
  return model.systemCodexMissingSignIn ? (
    <NoCliLoginButton provider="codex" identity={identity} hint={problem.lines[0]} />
  ) : (
    <SignInStepsButton identity={identity} problem={problem} />
  )
}

function codexSystemDefaultLanes(model: AccountsPaneSectionModel) {
  return getSystemDefaultLanes(
    model.accountRuntime,
    systemDefaultCandidates(
      model.codexAccounts.accounts,
      model.visibleCodexAccounts,
      model.accountVisibilityOptions
    ),
    model.codexAccounts,
    model.isRemoteAccountScope
  )
}

/** Calm label for a saved account row when it absorbs a hidden duplicate Codex CLI login. */
export function codexAlsoCliLoginLabel(model: AccountsPaneSectionModel, t: Translate): string {
  if (model.isRemoteAccountScope) {
    return t('accounts.cliLogin.alsoOnHost', 'Also the login on {{host}}', {
      host: model.accountRuntimeSentenceLabel
    })
  }
  return t('accounts.cliLogin.alsoThisComputer', "Also this computer's login")
}

function displayOrderedCodexAccounts(model: AccountsPaneSectionModel) {
  return model.accountOrder
    ? normalizeProviderAccountOrder(model.visibleCodexAccounts, model.accountOrder.value.codex)
    : model.visibleCodexAccounts
}

export function codexSystemDefaultDuplicate(
  model: AccountsPaneSectionModel,
  orderedAccounts: readonly AccountsPaneSectionModel['visibleCodexAccounts'][number][] = displayOrderedCodexAccounts(
    model
  )
) {
  return resolveCodexCliLoginDuplicateDisplay({
    runtime: model.accountRuntime.runtime,
    systemDefault: model.systemCodexIdentity,
    accounts: orderedAccounts,
    activeAccountId: model.activeCodexAccountId,
    systemDefaultNeedsSignIn: codexSystemDefaultSignedOut(model),
    showDuplicate: model.showDuplicateCodexCliLogin === true,
    keepVisible: clearsHiddenWslLanes(codexSystemDefaultLanes(model))
  })
}

/** Without a login there is nothing to switch back to, except a server's WSL lanes. */
export function codexSystemDefaultIsShown(
  model: AccountsPaneSectionModel,
  duplicate: ReturnType<typeof codexSystemDefaultDuplicate> = codexSystemDefaultDuplicate(model)
): boolean {
  if (duplicate.hideSystemDefaultRow) {
    return false
  }
  return (
    model.systemCodexIdentity?.authKind !== 'none' ||
    model.systemCodexActive ||
    clearsHiddenWslLanes(codexSystemDefaultLanes(model))
  )
}

export function codexSystemDefaultReading(model: AccountsPaneSectionModel) {
  const { accountRuntime, systemCodexIdentity, systemCodexNeedsSignIn } = model
  return systemCodexNeedsSignIn || systemCodexIdentity?.authKind === 'api-key'
    ? null
    : getObservedAccountUsage(model.codexAccountUsage, {
        accountId: null,
        runtime: accountRuntime.runtime,
        wslDistro: accountRuntime.wslDistro ?? null
      })
}

function codexSystemDefaultSignedOut(model: AccountsPaneSectionModel): boolean {
  const reading = codexSystemDefaultReading(model)
  return (
    model.systemCodexNeedsSignIn ||
    model.systemCodexMissingSignIn ||
    model.systemCodexIdentity?.authKind === 'none' ||
    codexCliReadingIndicatesSignOut(reading)
  )
}

export function codexSystemDefaultHint(model: AccountsPaneSectionModel, t: Translate): string {
  return cliLoginHint('codex', model, codexSystemDefaultSignedOut(model), t)
}

function HideDuplicateCliLoginButton({
  identity,
  onHide,
  t
}: {
  identity: string
  onHide: () => void
  t: Translate
}): React.JSX.Element {
  const label = t('accounts.cliLogin.hideFromList', 'Hide from list')
  return (
    <AccountTextTooltip
      text={t('accounts.cliLogin.hideFromListHint', 'Hide this duplicate row without signing out.')}
    >
      <Button
        type="button"
        variant="outline"
        size="toolbar"
        aria-label={`${label} · ${identity}`}
        onClick={onHide}
      >
        {label}
      </Button>
    </AccountTextTooltip>
  )
}

export function CodexHiddenDuplicateCliLoginNotice({
  account,
  onShow,
  t
}: {
  account: AccountsPaneSectionModel['visibleCodexAccounts'][number]
  onShow: () => void
  t: Translate
}): React.JSX.Element {
  return (
    <div
      data-settings-row=""
      data-duplicate-cli-login-hidden=""
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2 pl-6 text-xs text-muted-foreground"
    >
      <span className="min-w-0">
        {t(
          'accounts.cliLogin.duplicateHiddenNotice',
          '{{cliLogin}} is hidden because it matches {{account}}.',
          {
            cliLogin: cliLoginLabel('codex', t),
            account: getManagedAccountPrimaryLabel(account)
          }
        )}
      </span>
      <Button type="button" variant="outline" size="toolbar" onClick={onShow}>
        {t('accounts.cliLogin.showInList', 'Show in list')}
      </Button>
    </div>
  )
}

export function renderCodexSystemDefaultButton(
  model: AccountsPaneSectionModel,
  t: Translate,
  duplicate: ReturnType<typeof codexSystemDefaultDuplicate> = codexSystemDefaultDuplicate(model)
): React.JSX.Element {
  const {
    accountOwner,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    codexAction,
    runCodexAccountAction,
    setShowDuplicateCodexCliLogin,
    systemCodexActive,
    systemCodexIdentity,
    systemCodexMissingSignIn,
    systemCodexNeedsSignIn
  } = model
  const systemDefaultLanes = codexSystemDefaultLanes(model)
  const name = cliLoginLabel('codex', t)
  const email = systemCodexIdentity?.authKind === 'oauth' ? systemCodexIdentity.email : null
  const includesWsl = clearsHiddenWslLanes(systemDefaultLanes)
  const reading = codexSystemDefaultReading(model)
  const canAdd =
    Boolean(email) && !codexSystemDefaultSignedOut(model) && !cliLoginIsSaved('codex', model)
  const canHideDuplicate =
    Boolean(duplicate.duplicateAccount) && !includesWsl && Boolean(setShowDuplicateCodexCliLogin)
  const identity = systemDefaultIdentity(model, t)
  const hint = codexSystemDefaultHint(model, t)
  return (
    <AccountCard
      title={email ?? name}
      offer={
        canAdd ? (
          <AddCliLoginButton provider="codex" identity={identity} />
        ) : canHideDuplicate && setShowDuplicateCodexCliLogin ? (
          <HideDuplicateCliLoginButton
            identity={identity}
            onHide={() => setShowDuplicateCodexCliLogin(false)}
            t={t}
          />
        ) : undefined
      }
      label={identity}
      selecting={codexAction === 'select:system'}
      info={
        systemCodexNeedsSignIn || systemCodexIdentity?.authKind === 'api-key' ? null : (
          <AccountUsageDetails limits={reading} />
        )
      }
      usage={
        systemCodexIdentity?.authKind === 'api-key' ? undefined : (
          <AccountUsageSummary limits={reading} provider="codex" />
        )
      }
      active={systemCodexActive && model.codexAccountsLoaded !== false && !systemCodexMissingSignIn}
      problem={codexSystemDefaultProblem(model, t)}
      action={codexSystemDefaultSignIn(model, t)}
      shortAction={systemCodexMissingSignIn}
      notes={[hint]}
      fullFacts={[hint]}
      facts={email && !includesWsl ? [name] : undefined}
      detail={
        email && includesWsl
          ? t('accounts.selection.systemDefaultIncludingWsl', '{{value0}} · including WSL', {
              value0: name
            })
          : !email && (includesWsl || systemCodexIdentity?.authKind === 'api-key')
            ? getCodexSystemDefaultSubtitle(
                systemCodexIdentity,
                accountRuntimeSentenceLabel,
                t,
                includesWsl
              )
            : undefined
      }
      onSelect={
        // Already the one in use; choosing it again cannot sign it in.
        systemCodexActive && systemCodexMissingSignIn
          ? undefined
          : () =>
              void runSystemDefaultSelect(
                systemDefaultLanes,
                accountOwner,
                runCodexAccountAction,
                selectCodexProviderAccount
              )
      }
      selectDisabled={
        model.codexAccountsLoaded === false || codexAction !== 'idle' || accountRuntimeUnavailable
      }
    />
  )
}
