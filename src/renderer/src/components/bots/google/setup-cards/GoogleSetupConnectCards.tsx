// The setup's last two cards: the owner's own sign-in with the new app (a bot can't sign in for
// them), which ends on the accounts the bot may use, then what the bot can use.
import React, { useState } from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../../../native-chat/pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import { botErrorMessage } from '../../core/bot-presentation'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, type BotRef } from '@/lib/bot-hosts'
import { googleAccountApp } from '../../../../../../shared/google/google-account-app'
import type { GoogleStatusView } from '#shared/google/google-connect-types'
import { googleSetupAccount } from '#shared/google/google-setup-blocker'
import type { GoogleSetupRun } from '../../../../../../shared/google/google-setup-run'
import {
  googleReadyChoices,
  googleSetupBlockerIsConnect,
  googleSetupConnectOpen
} from '../../../../../../shared/google/google-setup-card-view'
import { GoogleAccountPicker } from '../GoogleAccountPicker'
import { type GoogleAccountChoiceBot, useGoogleAccountChoice } from '../GoogleAccountsChoice'
import {
  googleAccountChoices,
  googleReadinessFixer,
  useGoogleAdminCopy
} from '../google-account-readiness'
import { googleChoiceLogos, GoogleLogoStack } from '../GoogleServicePicker'
import { GoogleAddServiceDialog } from '../GoogleAddServiceDialog'
import { GoogleSignInWaiting } from '../GoogleSignInWaiting'
import { shareGoogleApp, useGoogleHost } from '../google-connect-client'
import { googleFixLabel, googleReadinessFace, googleReadinessRows } from '../google-copy'
import { useGoogleSignIn } from '../use-google-sign-in'
import { useBotHostLabel } from '../../hosts/use-bot-host-label'
import { GoogleSetupCardFrame, GoogleSetupReceipt } from './GoogleSetupCardParts'
import { googleSetupOwnerStep, googleSetupServicesList } from './google-setup-card-copy'
import { GoogleSetupBlockerPanel } from './GoogleSetupBlockerPanel'
import { answerGoogleSetup, useGoogleSetupBlocker } from './google-setup-run-store'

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
  // The account just signed in: the card then lists the accounts the bot may use, that one ticked. Kept with the
  // chat tab, so a sign-in that finishes while the chat is released still leads to the account step.
  const [signedIn, setSignedIn] = useNativeChatViewState<string | null>(
    `google-setup-signed-in:${run.id}`,
    null,
    KEPT_PROMPT_VIEWS
  )
  const done = run.steps.connect?.status === 'done'
  const open = googleSetupConnectOpen(run)
  const picking = newest && signedIn !== null && open
  const blocker = useGoogleSetupBlocker(bot)
  const stuck = blocker && googleSetupBlockerIsConnect(blocker) ? blocker : null
  const connect = async (): Promise<void> => {
    // Setup just made this computer's app, so even a saved account signs in through it.
    const account = await signIn.connect(run.services ?? ['gmail'], run.account, {
      currentApp: true
    })
    if (account) {
      setSignedIn(account.email)
    }
  }
  return (
    <div>
      <GoogleSetupCardFrame heading={HEADING()} trailing={googleSetupOwnerStep(3)}>
        {/* Signed in: the accounts list takes the card's place of the sign-in copy. */}
        {picking ? null : (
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
        ) : picking && signedIn ? (
          <GoogleSetupAccountsStep bot={bot} added={signedIn} run={run} />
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

/** The sign-in's last step: which accounts the bot may use, then Add tells the bot it's done. */
function GoogleSetupAccountsStep({
  bot,
  added,
  run
}: {
  bot: GoogleAccountChoiceBot
  added: string
  run: GoogleSetupRun
}): React.JSX.Element {
  const t = useTranslate()
  const choice = useGoogleAccountChoice(bot, added, `setup:${run.id}`)
  const add = async (): Promise<void> => {
    if (await choice.save()) {
      // Picks end only once setup took the answer; a failed answer keeps them for the next Add.
      await answerGoogleSetup(bot, 'step', ['done', 'connect'], run.id).then(
        choice.reset,
        (error: unknown) => toast.error(botErrorMessage(error))
      )
    }
  }
  return (
    <div className="mt-0.5">
      <p className="text-sm font-medium text-foreground">
        {t('bots.google.picker.caption', 'Accounts {{bot}} can use', { bot: bot.name })}
      </p>
      <div className="-mx-2 mt-1">
        <GoogleAccountPicker
          bot={bot}
          chosen={choice.chosen}
          onChosenChange={choice.setChosen}
          signInMemoryKey={`picker:${run.id}`}
        />
      </div>
      <Button
        size="xs"
        className="mt-2"
        disabled={choice.chosen.length === 0 || choice.saving || !choice.ready}
        onClick={() => void add()}
      >
        {t('bots.apps.add', 'Add')}
      </Button>
    </div>
  )
}

function setupAccountReadiness(run: GoogleSetupRun, google: GoogleStatusView | null) {
  const account = googleSetupAccount(run, google?.accounts ?? [])
  const ready = account ? googleReadyChoices(account) : google ? [] : (run.services ?? [])
  const problems =
    account?.status === 'connected'
      ? googleReadinessRows(account).filter(
          (row) => row.key !== 'contacts' && row.readiness.state !== 'ready'
        )
      : []
  return { account, ready, problems }
}

/** What the bot can now use. A service gets a label only when something's wrong with it. */
export function GoogleSetupConnectedCard({
  bot,
  botName,
  run
}: {
  bot: BotRef
  botName: string
  run: GoogleSetupRun
}): React.JSX.Element {
  const t = useTranslate()
  const host = useGoogleHost(botTarget(bot))
  const signIn = useGoogleSignIn(botTarget(bot), `setup-ready:${run.id}`)
  const google = host.status === 'ready' ? host.google : null
  const { account, ready, problems } = setupAccountReadiness(run, google)
  const disconnected = google !== null && account?.status !== 'connected'
  const email = account?.email ?? run.account
  const choices = account ? googleAccountChoices(account) : []
  const canReconnect = account?.status === 'reconnect' && choices.length > 0
  const app = account ? googleAccountApp(account, google?.client ?? null) : null
  const admin = useGoogleAdminCopy(app?.clientId ?? null)
  const fix = account
    ? googleReadinessFixer({
        target: botTarget(bot),
        account,
        onCopyForAdmin: admin.copyForAdmin,
        projectId: app?.projectId ?? null,
        onAllowAgain: (choices) => void signIn.connect(choices, account.email)
      })
    : null
  const [adding, setAdding] = useState(false)
  return (
    <GoogleSetupCardFrame
      heading={
        disconnected
          ? t('bots.google.title', 'Google')
          : t('bots.googleSetup.connected.heading', 'Google connected')
      }
    >
      <div className="mt-0.5 text-sm font-medium text-foreground">
        {disconnected
          ? email
            ? t('bots.googleSetup.blocker.signedOut', 'The sign-in for {{email}} ended.', { email })
            : t('bots.google.bot.nothingYet', 'Nothing yet. Connect Google first.')
          : email}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2.5 text-sm text-foreground">
        {/* Every service set up, with a label beside only the ones that need something. */}
        {disconnected ? null : (
          <GoogleLogoStack logos={googleChoiceLogos(run.services?.length ? run.services : ready)} />
        )}
        {ready.length > 0 ? (
          <span>
            {t('bots.googleSetup.connected.canUse', '{{bot}} can use {{services}}.', {
              bot: botName,
              services: googleSetupServicesList(ready)
            })}
          </span>
        ) : null}
        {problems.map((row) => {
          const face = googleReadinessFace(row.readiness)
          return (
            <span key={row.key} className="inline-flex items-center gap-1">
              <span className="text-muted-foreground">{row.label} ·</span>
              {face.fix && fix ? (
                <Button
                  variant="link"
                  size="inlineText"
                  disabled={face.fix === 'copy-for-admin' && !app?.clientId}
                  onClick={() => fix(row.readiness)}
                >
                  {face.fix === 'copy-for-admin' &&
                  admin.copiedLabel &&
                  admin.copiedService === row.readiness.service
                    ? admin.copiedLabel
                    : googleFixLabel(face.fix)}
                </Button>
              ) : (
                <span className="text-muted-foreground">{face.label}</span>
              )}
            </span>
          )
        })}
      </div>
      {admin.statusRegion}
      {signIn.state.kind === 'failed' ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {signIn.state.error}
        </p>
      ) : null}
      {signIn.state.kind === 'waiting' ? (
        <div className="mt-2">
          <GoogleSignInWaiting state={signIn.state} onCancel={signIn.cancel} />
        </div>
      ) : null}
      <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        {canReconnect ? (
          <Button
            variant="link"
            size="inlineText"
            disabled={signIn.state.kind === 'waiting'}
            onClick={() => void signIn.connect(choices, account.email)}
          >
            {t('bots.google.reconnect', 'Reconnect')}
          </Button>
        ) : account?.status === 'connected' ? (
          <Button variant="link" size="inlineText" onClick={() => setAdding(true)}>
            {t('bots.googleSetup.connected.add', 'Add a service')}
          </Button>
        ) : null}
        {(canReconnect || account?.status === 'connected') && run.kind === 'work' ? (
          <span aria-hidden>·</span>
        ) : null}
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
      {account?.status === 'connected' ? (
        <GoogleAddServiceDialog
          target={botTarget(bot)}
          open={adding}
          onOpenChange={setAdding}
          have={choices}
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
