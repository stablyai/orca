import React, { useEffect, useState } from 'react'
import { Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  refreshBotGitHub,
  useBotGitHub,
  useGitHubAwait
} from '@/lib/bots/connectors/bot-github-state'
import {
  addGitHubAccount,
  closeGitHubInstall,
  followGitHubInstall,
  type GitHubInstallRecord,
  gitHubSetupOwner,
  markGitHubTurnedOn,
  minimizeGitHubInstall
} from '@/lib/bots/connectors/bot-github-install-record'
import { readBots, updateBot } from '@/lib/bot-catalog'
import { botGitHubCalls } from '@/lib/bot-connector-host-calls'
import { cancelConnectorConnect } from '@/lib/bots/connectors/connector-connect-state'
import { useResumeAfterConnect } from '@/lib/bots/connectors/use-resume-after-connect'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import { BotHostSignInButton } from '../hosts/BotHostSignInButton'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import type { Bot } from '#shared/bot-types'
import {
  type ConnectorGitHubInstallation,
  gitHubLinkedAccounts,
  gitHubWorksAsOf
} from '#shared/connector-bot-github-contract'
import { signedOutHere } from '@/lib/host-copy/bot-host-copy'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { botErrorMessage } from '../core/bot-presentation'
import {
  OrcaCloudSignInDialogBody,
  OrcaCloudSignInGate,
  orcaCloudSignInReason
} from '../connectors/orca-cloud-sign-in'
import {
  ConnectWaiting,
  ConnectorSetupHeader,
  connectorSetupFor
} from '../connectors/connector-connect-parts'
import { useConfirmConnectorSignOut } from '../connectors/connector-sign-out-confirm'
import { GitHubWorksAsLine } from './GitHubWorksAsLine'
import { botGitHubErrorMessage, gitHubInstallMessage, gitHubPushesAs } from './bot-github-copy'
import { GitHubTryItPreview } from './GitHubTryItPreview'
import { GitHubLinkedPeople } from './GitHubLinkedPeople'
import { GitHubSetupCorner, GitHubSignedInLine } from './github-setup-header'
import { botGitHubSetupStep } from './github-setup-step'
import {
  GitHubFinishInBrowser,
  GitHubInstallBrowserPicker,
  GitHubInstalledRepositories,
  useGitHubInstallDismiss,
  useGitHubInstallTrip
} from './github-install-trip'

const GITHUB = { id: 'github', Icon: GitHubIcon } as const

function BotGitHubSetupFlow({
  bot,
  record,
  title,
  onSignInStart
}: {
  bot: Bot
  record: GitHubInstallRecord
  /** The dialog's title while setting up; done says the bot is on GitHub. */
  title: string
  onSignInStart: (attempt: Promise<void>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const view = useBotGitHub(bot.hostId)
  // The sign-in this setup starts was for turning the bot on: once it links where Orca is installed,
  // the bot turns on with no second click. A link from any other surface or setup doesn't count.
  const signIn = useResumeAfterConnect(bot.hostId, 'github', {
    owner: gitHubSetupOwner(record.bot),
    onStepAside: minimizeGitHubInstall,
    onLinked: () => {
      if (step.kind === 'turn-on' && bot.github === null) {
        void turnOn()
      }
    }
  })
  const connect = signIn.connect
  const awaiting = useGitHubAwait(bot.hostId) === 'checking'
  const [saving, setSaving] = useState(false)
  // A bot already on GitHub is done, unless a fresh sign-in needs its identity shown first.
  const on = record.turnedOn || (bot.github !== null && connect.status === 'idle')
  const step = botGitHubSetupStep(view, connect, on)
  const hostName = useBotHostLabel(bot.hostId)
  const confirmSignOut = useConfirmConnectorSignOut()
  const trip = useGitHubInstallTrip(record)

  // An organization owner approves whenever they get to it, so follow the state while this step shows.
  const installing = step.kind === 'install'
  useEffect(() => {
    if (installing) {
      followGitHubInstall()
    }
  }, [installing])

  const turnOn = async (): Promise<void> => {
    setSaving(true)
    try {
      await updateBot(bot, { github: {} })
      markGitHubTurnedOn()
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const cancelButton = (
    <Button variant="outline" onClick={closeGitHubInstall}>
      {t('bots.github.setup.cancel', 'Cancel')}
    </Button>
  )
  const intlLocale = useIntlLocale()
  const logins = view.status === 'ready' ? gitHubLinkedAccounts(view.github) : []
  const worksAs = gitHubWorksAsOf(view.status === 'ready' ? view.github : null, bot.id)
  // Only the login shown, on a cloud that links several; an older one unlinks its one link.
  const userId = view.status === 'ready' && view.github.accounts ? logins[0]?.userId : undefined
  const signedIn = (login: string): React.JSX.Element => (
    <GitHubSignedInLine
      who={
        logins.length > 1
          ? new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
              logins.map((entry) => `@${entry.login}`)
            )
          : `@${login}`
      }
      // Several linked logins are each the owner, so none is "not you".
      onNotYou={
        logins.length > 1
          ? null
          : () =>
              void (async () => {
                const hostBots = readBots().filter((entry) => entry.hostId === bot.hostId)
                if (await confirmSignOut(hostBots, { source: 'github', login })) {
                  await signIn.anotherAccount(
                    () => botGitHubCalls(bot.hostId).unlink({ userId }),
                    bot
                  )
                }
              })()
      }
    />
  )
  // GitHub's install page picks the account or organization and its repositories; the list follows.
  const installed = (step: {
    kind: 'turn-on' | 'done'
    installations: ConnectorGitHubInstallation[]
    installUrl: string
  }): React.JSX.Element => (
    <GitHubInstalledRepositories
      installations={step.installations}
      installUrl={step.installUrl}
      trip={trip}
      compact={step.kind === 'done'}
    />
  )

  // This computer's sign-in lapsed while open: the same ask, then setup again. A server's failed
  // step signs in that server instead.
  if (step.kind === 'failed' && signedOutHere(step, hostName)) {
    return (
      <OrcaCloudSignInDialogBody
        title={title}
        reason={orcaCloudSignInReason('github')}
        onCancel={closeGitHubInstall}
        onSignedIn={() => refreshBotGitHub(bot.hostId)}
        onSignInStart={onSignInStart}
        // A trip to GitHub still followed keeps its Minimize; otherwise Cancel is the way out.
        corner={
          record.waiting ? <GitHubSetupCorner minimize onEnd={closeGitHubInstall} /> : undefined
        }
      />
    )
  }
  const signedInStep = step.kind === 'install' || step.kind === 'turn-on' || step.kind === 'done'
  const header = (
    <ConnectorSetupHeader
      connector={GITHUB}
      title={
        step.kind === 'done'
          ? t('bots.github.setup.isOn', '{{name}} is on GitHub', { name: bot.name })
          : signedInStep
            ? title
            : t('bots.github.setup.connectTitle', 'Connect GitHub')
      }
      intro={connectorSetupFor(bot, hostName)}
      line={signedInStep ? signedIn(step.login) : undefined}
      done={step.kind === 'done'}
      bare
      corner={
        <GitHubSetupCorner
          minimize={
            step.kind === 'connect' ||
            step.kind === 'waiting' ||
            step.kind === 'install' ||
            // Still following a trip to GitHub (Orca's browser or the system one): × must not drop it.
            record.waiting ||
            awaiting
          }
          onEnd={closeGitHubInstall}
        />
      }
    />
  )
  const body = ((): React.JSX.Element => {
    switch (step.kind) {
      case 'checking':
        return (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('bots.github.setup.checking', 'Checking GitHub…')}
          </p>
        )
      case 'failed':
        return (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {botGitHubErrorMessage(step.code, hostName)}
            </p>
            <DialogFooter>
              {step.code === 'github_off' ? (
                <Button variant="outline" onClick={closeGitHubInstall}>
                  {t('bots.github.setup.close', 'Close')}
                </Button>
              ) : (
                cancelButton
              )}
              {step.code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
                <BotHostSignInButton bot={bot} onClose={closeGitHubInstall} />
              ) : step.code === 'github_off' ? null : (
                <Button onClick={() => void refreshBotGitHub(bot.hostId)}>
                  {t('bots.github.setup.retry', 'Try again')}
                </Button>
              )}
            </DialogFooter>
          </div>
        )
      case 'connect':
        // Progressive disclosure: only what connecting needs; how to ask waits for Done.
        return (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm">
                {t(
                  'bots.github.connect.pickRepositories',
                  'Sign in and choose which repositories {{name}} can work in.',
                  { name: bot.name }
                )}
              </p>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Lock className="size-3.5 shrink-0" />
                {t('bots.github.connect.readsOnly', 'Orca only reads your GitHub username and id.')}
              </p>
            </div>
            {step.error ? (
              <p role="alert" className="text-sm text-destructive">
                {botGitHubErrorMessage(step.error, hostName)}
              </p>
            ) : null}
            <DialogFooter>
              {cancelButton}
              <ConnectorPageBrowserPicker
                bot={bot}
                service="GitHub"
                label={t('bots.github.connect.button', 'Connect GitHub')}
                choices={connectorBrowserChoices('loopback', {
                  hostId: bot.hostId,
                  pairedFallback: true
                })}
                onChoose={(destination) => void signIn.start({ bot, destination })}
                disabled={connect.status === 'waiting'}
                className="w-auto"
              />
            </DialogFooter>
          </div>
        )
      case 'waiting':
        return (
          <ConnectWaiting
            label={t('bots.github.connect.waiting', 'Finish signing in to GitHub in your browser…')}
            onCancel={() => cancelConnectorConnect(bot.hostId, 'github')}
          />
        )
      case 'install':
        return (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{gitHubInstallMessage(step)}</p>
            {trip.inSystemBrowser ? (
              <GitHubFinishInBrowser trip={trip} url={step.installUrl} />
            ) : awaiting ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                {t(
                  'bots.github.setup.installing',
                  'Waiting for the install, or for an owner of the organization to approve…'
                )}
              </p>
            ) : null}
            <DialogFooter>
              {cancelButton}
              <GitHubInstallBrowserPicker
                trip={trip}
                url={step.installUrl}
                before={[]}
                label={t('bots.github.setup.installApp', 'Install app')}
              />
            </DialogFooter>
          </div>
        )
      case 'turn-on':
        return (
          <div className="space-y-4">
            {installed(step)}
            <section>
              <GitHubLinkedPeople bot={bot} />
            </section>
            <DialogFooter>
              {cancelButton}
              <Button disabled={saving} onClick={() => void turnOn()}>
                {t('bots.github.setup.add', 'Add')}
              </Button>
            </DialogFooter>
          </div>
        )
      case 'done':
        // Who can ask is edited later in the GitHub connector's settings (BotGitHubCard), not here.
        return (
          <div className="space-y-4">
            <div className="space-y-2">
              <GitHubTryItPreview bot={bot} login={step.login} userId={step.userId} />
              {worksAs ? (
                <GitHubWorksAsLine bot={bot} worksAs={worksAs} />
              ) : (
                <p className="text-xs text-muted-foreground">{gitHubPushesAs(bot, hostName)}</p>
              )}
            </div>
            {installed(step)}
            {step.error ? (
              <p role="alert" className="text-sm text-destructive">
                {botGitHubErrorMessage(step.error, hostName)}
              </p>
            ) : null}
            <DialogFooter>
              {step.error ? (
                <Button variant="outline" onClick={() => addGitHubAccount(bot)}>
                  {t('bots.github.setup.retry', 'Try again')}
                </Button>
              ) : null}
              <Button onClick={closeGitHubInstall}>{t('bots.github.setup.finish', 'Done')}</Button>
            </DialogFooter>
          </div>
        )
    }
  })()
  return (
    <>
      {header}
      {body}
    </>
  )
}

/** "Add connector → GitHub": one browser trip signs in and installs the Orca app, then the bot is turned on.
 *  Rendered from the saved record: minimizing closes it, overlay and all, and Expand builds it again. */
export function BotGitHubSetupDialog({
  bot,
  record
}: {
  bot: Bot
  record: GitHubInstallRecord
}): React.JSX.Element {
  const t = useTranslate()
  const open = record.surface === 'dialog'
  const { dismiss, ...orcaSignIn } = useGitHubInstallDismiss(record)
  const title = record.wasOn
    ? t('bots.github.setup.titleOn', '{{name}} in GitHub', { name: bot.name })
    : t('bots.github.setup.addTitle', 'Add {{name}}', { name: bot.name })
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : dismiss())}>
      {/* It ends on who signed in and who gets access: a trust decision. */}
      <DialogContent
        surface="security"
        size="form"
        showCloseButton={false}
        className="sm:max-w-[440px]"
        // Focus lands on the dialog, not a button, so a mouse-opened dialog shows no focus ring.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus()
          }
        }}
      >
        {open ? (
          <div className="flex min-w-0 flex-col gap-4">
            <OrcaCloudSignInGate
              {...orcaSignIn}
              hostId={bot.hostId}
              title={title}
              reason={orcaCloudSignInReason('github')}
              onCancel={closeGitHubInstall}
              resume={() => refreshBotGitHub(bot.hostId)}
              corner={
                record.waiting ? (
                  <GitHubSetupCorner minimize onEnd={closeGitHubInstall} />
                ) : undefined
              }
            >
              <BotGitHubSetupFlow bot={bot} record={record} title={title} {...orcaSignIn} />
            </OrcaCloudSignInGate>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
