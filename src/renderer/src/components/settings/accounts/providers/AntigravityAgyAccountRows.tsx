import { AlertCircle, LogIn, RefreshCw, Save } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { agyAccountSearchText, agyAccountView } from './antigravity-account-view'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { Button } from '../../../ui/button'
import { AntigravityChatSignInFlowPanel } from '../../../provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityVerificationCallout } from '../../../provider-accounts/AntigravityVerificationCallout'
import type { AntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { AccountCard, AccountCardPlaceholder, AccountCardTag } from '../account-card'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { SavedAccountList } from '../provider-account-list'
import { AntigravityAgySignedInCard } from './AntigravityAgySignedInCard'
import {
  AntigravitySavedAccountCard,
  type AntigravityAccountRename
} from './AntigravitySavedAccountCard'

export type AntigravityAccountAction = 'List' | 'ReadCurrent' | 'AddCurrent' | 'Select' | 'Remove'

/** A failed account action, shown on the card it acted on: a saved account, or agy's current login. */
export type AntigravityAccountError = { message: string; accountId: string | null }

/** agy's Google logins, which agy in the terminal and Google-account chats share: the current
 *  login, then saved accounts. With `signIn`, signing in and adding an account run in Orca. */
export function AntigravityAgyAccountRows({
  state,
  view = agyAccountView(state),
  showSetup = true,
  showCurrent = true,
  deferSignInPanel = false,
  selectingId,
  error,
  busy,
  windowsHost,
  run,
  reorder,
  rename,
  pause,
  signIn,
  terminalOnly = false
}: {
  state: AntigravityAccountState | null
  view?: ReturnType<typeof agyAccountView>
  showSetup?: boolean
  showCurrent?: boolean
  deferSignInPanel?: boolean
  selectingId?: string | null
  error: AntigravityAccountError | null
  busy: boolean
  windowsHost: boolean
  run: (action: AntigravityAccountAction, accountId?: string) => void
  reorder?: (accountIds: string[]) => void
  rename?: AntigravityAccountRename
  pause?: AccountsPanePaused
  /** This host's in-app agy sign-in; absent where Orca can't run it (a WSL distro). */
  signIn?: AntigravityChatSignInControls
  /** Chats sign in another way, so agy's active account serves only the terminal. */
  terminalOnly?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const signingIn = signIn?.ownFlow === true
  // Until Orca reads agy's login it can't tell which account holds it, so nothing changed yet.
  const unread = state?.currentAccount?.unread === true
  const { currentExpiredAt, launchesUse, readings } = view
  // agy started with AGY_ADC_AUTH signs in with gcloud; the Google logins below wait unused.
  const adc = state?.agyAdcAuth === true
  const signInVerification = !adc && !signingIn ? (signIn?.verification ?? null) : null
  const signInAlert =
    !signInVerification && signIn?.alert ? <ActionError message={signIn.alert} /> : null
  const expiredTag = t('accounts.antigravity.expired', 'Expired')
  const expiredOn = (at: number) =>
    t('accounts.antigravity.expiredOn', 'Expired {{date}}', {
      date: new Date(at).toLocaleDateString(locale)
    })
  const signInAgainButton =
    signIn && !adc ? (
      <Button
        size="xs"
        variant="outline"
        disabled={busy || signIn.signInDisabled}
        onClick={signIn.addAccount}
      >
        <LogIn />
        {t('accounts.antigravity.signInAgain', 'Sign in again')}
      </Button>
    ) : null
  const saveCurrent = (
    <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => run('AddCurrent')}>
      <Save />
      {t('accounts.antigravity.saveShort', 'Save')}
    </Button>
  )
  // An error about agy's current login sits on its card; one about a saved account, on that one.
  const errorOn = (accountId: string | null) =>
    error && state && error.accountId === accountId ? <ActionError message={error.message} /> : null
  const currentError = errorOn(null)
  const changed = Boolean(
    !unread && state?.selectedAccountId && state.activeAccountId !== state.selectedAccountId
  )
  const changedText =
    windowsHost && !state?.restoresSelectionAtLaunch
      ? t(
          'accounts.antigravity.windowsChanged',
          'The host default account changed. Select a saved account to apply it again.'
        )
      : t(
          'accounts.antigravity.changed',
          'The native account changed. Select a saved account again before launching agy.'
        )
  const changedNote = <span className="text-status-warning-text">{changedText}</span>
  // An expired login shows a failed sign-in on its row; any other login, under the accounts.
  const alertBelow =
    !adc && Boolean(state?.currentAccount) && !signingIn && currentExpiredAt === undefined
  // An error about the current login shows on its card when there is one, else above the cards.
  const currentCard = Boolean(
    showCurrent &&
    state &&
    !signingIn &&
    (!state.currentAccount ||
      unread ||
      !state.activeAccountId ||
      state.accounts.some((account) => account.id === state.activeAccountId))
  )
  const cards: React.ReactNode[] = []
  if (adc) {
    cards.push(
      <AccountCard
        key="adc"
        title={t('accounts.antigravity.adcTitle', 'gcloud credentials')}
        tags={
          <AccountCardTag tone="runtime">
            {t('accounts.antigravity.environment', 'Environment')}
          </AccountCardTag>
        }
        detail={
          <span className="min-w-0">
            {/* Chats in Orca's own agy home (Gemini API key, Enterprise) launch without it. */}
            {state?.chatUsesAgy || state?.chatAgySignedOut
              ? t(
                  'accounts.antigravity.adcAuth',
                  'AGY_ADC_AUTH is set, so agy and chats use gcloud · unset it to use a Google account'
                )
              : t(
                  'accounts.antigravity.adcAuthTerminal',
                  'AGY_ADC_AUTH is set, so agy in the terminal uses gcloud · unset it to use a Google account'
                )}
          </span>
        }
      />
    )
  }
  if (error && state && error.accountId === null && !currentCard) {
    cards.push(
      <p key="error" className="text-xs">
        <ActionError message={error.message} />
      </p>
    )
  } else if (error && !state) {
    cards.push(
      <AccountCard
        key="error"
        title={t('accounts.antigravity.loadFailed', "Couldn't load agy accounts")}
        attention
        detail={<ActionError message={error.message} />}
        actions={
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => run('List')}>
            <RefreshCw />
            {t('accounts.antigravity.retry', 'Retry')}
          </Button>
        }
      />
    )
  } else if (!state) {
    cards.push(
      <AccountCardPlaceholder key="loading">
        {t('accounts.antigravity.loading', 'Loading accounts…')}
      </AccountCardPlaceholder>
    )
  }
  // A running sign-in takes the current login's place; its panel sits under the header.
  if (showCurrent && !adc && !signingIn && state && !state.currentAccount) {
    cards.push(
      <AccountCard
        key="signed-out"
        title={t('accounts.antigravity.notSignedIn', 'Not signed in')}
        detail={
          <DetailLines>
            {currentError ??
              signInAlert ??
              (signIn ? null : (
                <span>
                  {t('accounts.antigravity.runAgy', 'Run agy on this host to sign in')}
                  {' · '}
                  <a
                    className="text-foreground underline underline-offset-2"
                    href="https://antigravity.google/docs/cli/install/"
                    target="_blank"
                    onClick={openAppHttpLinkFromAnchor}
                    rel="noopener noreferrer"
                  >
                    {t('accounts.antigravity.signInHelp', 'Sign-in help')}
                  </a>
                </span>
              ))}
            {changed ? changedNote : null}
          </DetailLines>
        }
        actions={
          signIn ? (
            <Button size="xs" disabled={signIn.signInDisabled} onClick={signIn.start}>
              {t('accounts.antigravity.signInGoogle', 'Sign in with Google')}
            </Button>
          ) : undefined
        }
      />
    )
  } else if (showCurrent && !signingIn && unread) {
    cards.push(
      <AntigravityAgySignedInCard
        key="current"
        error={currentError}
        busy={busy}
        onShow={() => run('ReadCurrent')}
      />
    )
  } else if (showCurrent && !signingIn && state?.currentAccount && !state.activeAccountId) {
    const { email, identityKnown } = state.currentAccount
    const expiredAt = currentExpiredAt
    const expired = expiredAt !== undefined
    cards.push(
      <AccountCard
        key="current"
        title={
          email ??
          (expired
            ? t('accounts.antigravity.googleLogin', 'Google login')
            : t('accounts.antigravity.currentLogin', 'Current agy login'))
        }
        active={!adc && !expired}
        attention={expired ? expiredTag : undefined}
        detail={
          currentError ??
          (expiredAt !== undefined ? (
            <DetailLines>
              {signInAlert}
              <span className="truncate">
                {adc
                  ? t('accounts.antigravity.expiredUnused', 'Expired {{date}} · not saved', {
                      date: new Date(expiredAt).toLocaleDateString(locale)
                    })
                  : expiredOn(expiredAt)}
              </span>
            </DetailLines>
          ) : changed ? (
            changedNote
          ) : (
            <span className="truncate">
              {email
                ? t('accounts.antigravity.currentNotSaved', 'Current agy login · not saved')
                : t(
                    'accounts.antigravity.noEmailNotSaved',
                    "agy didn't report an email · not saved"
                  )}
            </span>
          ))
        }
        actions={
          expired ? (
            <>
              {identityKnown ? saveCurrent : null}
              {signInAgainButton}
            </>
          ) : (
            saveCurrent
          )
        }
      />
    )
  }
  const savedAccounts = state?.accounts ?? []
  const savedAccountFallback = t('accounts.antigravity.saved', 'Saved Google account')
  if (savedAccounts.length > 0) {
    cards.push(
      <SavedAccountList
        key="saved-accounts"
        accounts={savedAccounts}
        t={t}
        reorder={
          reorder && {
            move: reorder,
            saving: busy || signIn?.signingIn,
            label: (account) => getOptionalEmailAccountPrimaryLabel(account, savedAccountFallback)
          }
        }
        getSearchText={(account) => agyAccountSearchText(account, savedAccountFallback)}
        renderAccount={(account, orderHandle) => {
          const active = state?.activeAccountId === account.id
          const expiredAt = active ? currentExpiredAt : undefined
          const expired = expiredAt !== undefined
          const note =
            expiredAt !== undefined
              ? expiredOn(expiredAt)
              : account.id === launchesUse
                ? t('accounts.antigravity.launchesUse', 'New agy launches use this account')
                : launchesUse && active
                  ? t('accounts.antigravity.loginNow', "agy's login right now")
                  : active && terminalOnly && !adc
                    ? t(
                        'accounts.antigravity.terminalUses',
                        'agy in the terminal uses this account'
                      )
                    : null
          return (
            <AntigravitySavedAccountCard
              key={account.id}
              account={account}
              orderHandle={orderHandle}
              active={active}
              drifted={Boolean(launchesUse)}
              selecting={selectingId === account.id}
              limits={readings.get(account.id)}
              unreadStatus={view.unreadStatus(account.id)}
              paused={pause?.isPaused('antigravity', account.id) === true}
              onTogglePause={pause && (() => pause.toggle('antigravity', account.id))}
              adc={adc}
              expiredTag={expiredTag}
              expired={expired}
              cardError={errorOn(account.id) ?? (active ? currentError : null)}
              signInAlert={signInAlert}
              note={note}
              busy={busy}
              rename={rename}
              signInAgain={
                !adc && signIn
                  ? { disabled: signIn.signInDisabled, onClick: signIn.addAccount }
                  : undefined
              }
              savedAccountFallback={savedAccountFallback}
              t={t}
              onSelect={() => run('Select', account.id)}
              onRemove={() => run('Remove', account.id)}
            />
          )
        }}
      />
    )
  }
  if (showSetup && signInVerification && signIn) {
    cards.push(
      <div key="sign-in-verification" data-settings-row="" className="py-3">
        <AntigravityVerificationCallout
          verification={signInVerification}
          retryDisabled={busy || signIn.signInDisabled}
          retryError={signIn.requestError}
          onRetry={signIn.start}
          onDismiss={signIn.dismissError}
        />
      </div>
    )
  } else if (showSetup && alertBelow && signInAlert) {
    cards.push(
      <p key="sign-in-alert" className="text-xs">
        {signInAlert}
      </p>
    )
  } else if (showSetup && !signIn && !adc && state?.currentAccount) {
    // Where Orca can't run agy's sign-in (a WSL distro), adding an account takes these steps.
    cards.push(
      <p
        key="add-help"
        data-settings-row=""
        className="py-3 text-settings-detail text-muted-foreground"
      >
        {t(
          'accounts.antigravity.addAccountHelp',
          'To add an account, run /logout in agy, sign in again, then Save it here.'
        )}
      </p>
    )
  }
  return (
    <>
      {signingIn && !deferSignInPanel ? (
        <AntigravityChatSignInFlowPanel
          signIn={signIn}
          title={
            <p className="text-sm font-medium">
              {t('accounts.antigravity.signInGoogle', 'Sign in with Google')}
            </p>
          }
        />
      ) : null}
      {cards}
    </>
  )
}

/** Detail lines that each start on their own line once they don't fit side by side. */
function DetailLines({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">{children}</span>
}

function ActionError({ message }: { message: string }): React.JSX.Element {
  return (
    <span role="alert" className="flex min-w-0 items-start gap-1.5 text-destructive">
      <AlertCircle className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </span>
  )
}
