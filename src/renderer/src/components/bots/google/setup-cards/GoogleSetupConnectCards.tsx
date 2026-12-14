// The setup's last two cards: the owner's own sign-in with the new app (a bot can't sign in for
// them), which turns Google on for the bot with that account, then what the bot can use.
import React, { useState } from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../../../native-chat/pane/ownership/native-chat-view-memory'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  botGoogleAccess,
  botMayUseGoogleAccount
} from '../../../../../../shared/google/google-bot-accounts'
import { googleAccountApp } from '../../../../../../shared/google/google-account-app'
import { googleSetupAccount } from '../../../../../../shared/google/google-setup-blocker'
import type { GoogleSetupRun } from '../../../../../../shared/google/google-setup-run'
import {
  googleReadyChoices,
  googleSetupBlockerIsConnect,
  googleSetupConnectOpen
} from '../../../../../../shared/google/google-setup-card-view'
import type { GoogleAccountChoiceBot } from '../GoogleAccountsChoice'
import {
  googleAccountChoices,
  googleReadinessFixer,
  googleSignInChoices
} from '../google-account-readiness'
import { googleChoiceLogos, GoogleLogoStack } from '../GoogleServicePicker'
import { GoogleAddServiceDialog } from '../GoogleAddServiceDialog'
import { GoogleSignInWaiting } from '../GoogleSignInWaiting'
import { shareGoogleApp, useGoogleHost } from '../google-connect-client'
import { googleFixLabel, googleReadinessFace, googleReadinessRows } from '../google-copy'
import { useGoogleSignIn } from '../use-google-sign-in'
import { useBotHostLabel } from '../../use-bot-host-label'
import { GoogleSetupCardFrame, GoogleSetupReceipt } from './GoogleSetupCardParts'
import { googleSetupOwnerStep, googleSetupServicesList } from './google-setup-card-copy'
import { GoogleSetupBlockerPanel } from './GoogleSetupBlockerPanel'
import { useGoogleSetupBlocker } from './google-setup-run-store'
import { GoogleTurnOnLine, useGoogleSetupGrant } from './GoogleSetupTurnOn'

const HEADING = (): string => translate('bots.googleSetup.heading', 'Connect Google')

export function GoogleSetupConnectCard({
  bot,
  run,
  newest
}: {
  bot: GoogleAccountChoiceBot
  run: GoogleSetupRun
  /** Orca writes this card again at the bottom when sign-in waits; an older copy only points there. */
  newest: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const signIn = useGoogleSignIn(botTarget(bot), `setup-connect:${run.id}`)
  const host = useBotHostLabel(bot.hostId)
  // The account just signed in, kept with the chat tab: a grant that didn't land offers Turn on again,
  // never another sign-in.
  const [signedIn, setSignedIn] = useNativeChatViewState<string | null>(
    `google-setup-signed-in:${run.id}`,
    null,
    KEPT_PROMPT_VIEWS
  )
  const { granting, grant } = useGoogleSetupGrant(bot, run)
  const done = run.steps.connect?.status === 'done'
  const open = googleSetupConnectOpen(run)
  const canUse = signedIn !== null && botMayUseGoogleAccount(botGoogleAccess(bot), signedIn)
  const turningOn = newest && signedIn !== null && (open || granting || canUse)
  const blocker = useGoogleSetupBlocker(bot)
  const stuck = blocker && googleSetupBlockerIsConnect(blocker) ? blocker : null
  const connect = async (): Promise<void> => {
    // Setup just made this computer's app, so even a saved account signs in through it.
    const account = await signIn.connect(run.services ?? ['gmail'], run.account, {
      currentApp: true
    })
    if (account) {
      setSignedIn(account.email)
      // Here, not from the card: the run can finish, and the card go, as the sign-in lands.
      await grant(account.email)
    }
  }
  return (
    <div>
      <GoogleSetupCardFrame heading={HEADING()} trailing={googleSetupOwnerStep(3)}>
        {/* Signed in: the account and whether the bot can use it take the sign-in copy's place. */}
        {turningOn ? null : (
          <>
            <div className="mt-0.5 text-sm font-medium text-foreground">
              {run.account
                ? t('bots.googleSetup.connect.titleAccount', 'Sign in to connect {{email}}', {
                    email: run.account
                  })
                : t('bots.googleSetup.connect.title', 'Sign in to connect')}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {host
                ? t(
                    'bots.googleSetup.connect.noteOnHost',
                    'Your browser opens Google’s sign-in. Your Google sign-in stays on {{host}}.',
                    { host }
                  )
                : t(
                    'bots.googleSetup.connect.note',
                    'Your browser opens Google’s sign-in. Your Google sign-in stays on this computer.'
                  )}
            </p>
            {open && run.kind !== 'work' ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  'bots.googleSetup.connect.warning',
                  'Google will show a warning because this app is yours and brand new. Choose Advanced, then Go to Orca, and tick every box on the next screen.'
                )}
              </p>
            ) : null}
          </>
        )}
        {/* A failed sign-in says so whichever buttons follow, the blocker's or Sign in. */}
        {signIn.state.kind === 'failed' ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {signIn.state.error}
          </p>
        ) : null}
        {/* An older copy never acts, done or not; it points down while something is left to press. */}
        {!newest ? (
          stuck || open ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t('bots.googleSetup.movedDown', 'Continued further down.')}
            </p>
          ) : null
        ) : signIn.state.kind === 'waiting' ? (
          <div className="mt-2">
            <GoogleSignInWaiting
              state={signIn.state}
              onCancel={signIn.cancel}
              personal={run.kind === 'personal'}
            />
          </div>
        ) : turningOn && signedIn ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm">
            <span className="w-full font-medium text-foreground [overflow-wrap:anywhere]">
              {signedIn}
            </span>
            <GoogleTurnOnLine
              botName={bot.name}
              canUse={canUse}
              text={t('bots.googleSetup.connected.canUse', '{{bot}} can use {{services}}.', {
                bot: bot.name,
                services: googleSetupServicesList(run.services ?? ['gmail'])
              })}
              granting={granting}
              onPress={() => void grant(signedIn)}
            />
          </div>
        ) : stuck ? (
          <GoogleSetupBlockerPanel bot={bot} run={run} blocker={stuck} signIn={signIn} />
        ) : open ? (
          <div className="mt-2">
            <Button size="xs" onClick={() => void connect()}>
              {t('bots.google.signIn', 'Sign in to Google')}
            </Button>
          </div>
        ) : null}
      </GoogleSetupCardFrame>
      {done ? (
        <GoogleSetupReceipt
          text={
            run.account
              ? t('bots.googleSetup.receipt.signedInAs', '✓ Signed in as {{email}}', {
                  email: run.account
                })
              : t('bots.googleSetup.receipt.signedIn', '✓ Signed in')
          }
        />
      ) : null}
    </div>
  )
}

/** What the bot can now use. A service gets a label only when something's wrong with it. */
export function GoogleSetupConnectedCard({
  bot,
  botName,
  run
}: {
  bot: Bot
  botName: string
  run: GoogleSetupRun
}): React.JSX.Element {
  const t = useTranslate()
  const host = useGoogleHost(botTarget(bot))
  const signIn = useGoogleSignIn(botTarget(bot), `setup-ready:${run.id}`)
  const { granting, grant } = useGoogleSetupGrant(bot, run)
  const google = host.status === 'ready' ? host.google : null
  const account = google ? googleSetupAccount(run, google.accounts) : null
  const rows = account ? googleReadinessRows(account).filter((row) => row.key !== 'contacts') : []
  const ready = account ? googleReadyChoices(account) : (run.services ?? [])
  const app = account ? googleAccountApp(account, google?.client ?? null) : null
  const fix = account
    ? googleReadinessFixer({
        target: botTarget(bot),
        account,
        clientId: app?.clientId ?? null,
        projectId: app?.projectId ?? null,
        onAllowAgain: (choices) => void signIn.connect(choices, account.email)
      })
    : null
  const problems = rows.filter((row) => row.readiness.state !== 'ready')
  const [adding, setAdding] = useState(false)
  return (
    <GoogleSetupCardFrame heading={t('bots.googleSetup.connected.heading', 'Google connected')}>
      <div className="mt-0.5 text-sm font-medium text-foreground">
        {account?.email ?? run.account}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2.5 text-sm text-foreground">
        {/* Every service set up, with a label beside only the ones that need something. */}
        <GoogleLogoStack logos={googleChoiceLogos(run.services?.length ? run.services : ready)} />
        {account ? (
          <GoogleTurnOnLine
            botName={botName}
            canUse={
              account.status === 'connected' &&
              botMayUseGoogleAccount(botGoogleAccess(bot), account.email)
            }
            signedOut={account.status !== 'connected'}
            text={
              ready.length > 0
                ? t('bots.googleSetup.connected.canUse', '{{bot}} can use {{services}}.', {
                    bot: botName,
                    services: googleSetupServicesList(ready)
                  })
                : ''
            }
            granting={granting}
            waiting={signIn.state.kind === 'waiting'}
            onPress={() =>
              void (account.status === 'connected'
                ? grant(account.email)
                : signIn
                    .connect(googleSignInChoices(account), account.email)
                    .then((connected) => connected && grant(connected.email)))
            }
          />
        ) : null}
        {problems.map((row) => {
          const face = googleReadinessFace(row.readiness)
          return (
            <span key={row.key} className="inline-flex items-center gap-1">
              <span className="text-muted-foreground">{row.label} ·</span>
              {face.fix && fix ? (
                <Button variant="link" size="inlineText" onClick={() => fix(row.readiness)}>
                  {googleFixLabel(face.fix)}
                </Button>
              ) : (
                <span className="text-muted-foreground">{face.label}</span>
              )}
            </span>
          )
        })}
      </div>
      {signIn.state.kind === 'waiting' ? (
        <div className="mt-2">
          <GoogleSignInWaiting state={signIn.state} onCancel={signIn.cancel} />
        </div>
      ) : signIn.state.kind === 'failed' ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {signIn.state.error}
        </p>
      ) : null}
      <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        {account ? (
          <Button variant="link" size="inlineText" onClick={() => setAdding(true)}>
            {t('bots.googleSetup.connected.add', 'Add a service')}
          </Button>
        ) : null}
        {account && run.kind === 'work' ? <span aria-hidden>·</span> : null}
        {run.kind === 'work' ? (
          <Button
            variant="link"
            size="inlineText"
            onClick={() => shareGoogleApp(botTarget(bot), google?.client?.projectId)}
          >
            {t('bots.googleSetup.connected.share', 'Share setup')}
          </Button>
        ) : null}
      </div>
      {account ? (
        <GoogleAddServiceDialog
          open={adding}
          onOpenChange={setAdding}
          have={googleAccountChoices(account)}
          projectId={app?.projectId ?? undefined}
          account={account.email}
          onSignIn={(services) => {
            setAdding(false)
            void signIn.connect(services, account.email)
          }}
        />
      ) : null}
    </GoogleSetupCardFrame>
  )
}
