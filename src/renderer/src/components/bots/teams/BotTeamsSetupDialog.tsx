// @protected-copy: drawn inside the security-surface setup dialog
// "Connect Microsoft Teams": sign in to Microsoft, then what each admin of the company has to do.
import React, { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotTeams, useBotTeams, useBotTeamsWait } from '@/lib/bot-teams-state'
import {
  cancelConnectorConnect,
  startTeamsSetup,
  useConnectorConnect
} from '@/lib/connector-connect-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { signedOutHere } from '@/lib/host-copy/bot-host-copy'
import { botTeamsCompanies, type Bot } from '#shared/bot-types'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { BotAvatar } from '../avatars/BotAvatar'
import {
  ConnectWaiting,
  ConnectorSetupHeader,
  connectorSetupFor
} from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import {
  OrcaCloudSignInDialogBody,
  OrcaCloudSignInGate,
  orcaCloudSignInReason
} from '../connectors/orca-cloud-sign-in'
import { BotHostSignInButton } from '../hosts/BotHostSignInButton'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botTeamsErrorMessage, isTeamsHostError, isTeamsRefusalFinal } from './bot-teams-copy'
import { teamsSetupStep, teamsStateMoves } from './teams-setup-step'
import { TeamsCompanyStep } from './TeamsCompanyStep'
import { TeamsConsentMessage, TeamsProblem, TeamsProgressLine } from './TeamsSetupParts'

const TEAMS = { id: 'teams', Icon: TeamsIcon } as const
const TRIP = 'teams-setup'

function TeamsHowItLooks({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center gap-3 rounded-lg border border-border bg-background p-3">
        <span className="size-10 shrink-0">
          <BotAvatar bot={bot} className="size-full" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{bot.name}</p>
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.teams.prepare.seen',
              'In Teams, people see this name and its initials on a colored square, not this picture.'
            )}
          </p>
        </div>
      </div>
      <p className="text-sm">
        {t(
          'bots.teams.prepare.check',
          'Check the name first. Changing it later needs your Teams admin again.'
        )}
      </p>
    </>
  )
}

/** Microsoft never comes back from its own refusal, so what to do then is said while it waits. */
function TeamsSignInWaiting({
  name,
  allowUrl,
  workAccount,
  onCancel
}: {
  name: string
  allowUrl: string | undefined
  workAccount: string
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const stopped = allowUrl ? (
    <>
      <p>
        {t(
          'bots.teams.setup.stoppedHelp',
          'Use your work account. If Microsoft still stops you, send your admin this message.'
        )}
      </p>
      <TeamsConsentMessage name={name} link={allowUrl} />
    </>
  ) : (
    workAccount
  )
  return (
    <ConnectWaiting
      label={t('bots.teams.setup.waiting', 'Finish signing in to Microsoft in your browser…')}
      onCancel={onCancel}
      help={stopped}
    />
  )
}

function TeamsNotTheMaker({
  name,
  domain,
  code
}: {
  name: string
  domain: string | undefined
  code: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <TeamsProblem
      headline={
        domain
          ? t(
              'bots.teams.problem.notTheMaker',
              'Someone else began setting {{name}} up at {{company}}.',
              { name, company: domain }
            )
          : t(
              'bots.teams.problem.notTheMakerUnnamed',
              'Someone else at your company began setting {{name}} up.',
              { name }
            )
      }
      next={t(
        'bots.teams.problem.notTheMakerNext',
        'Microsoft lets only that person finish. Ask them, or sign in with the account you began with.'
      )}
      code={code}
    />
  )
}

function TeamsSetupFlow({
  bot,
  companyId: openedOn,
  title,
  onClose
}: {
  bot: Bot
  companyId: string | undefined
  title: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { name, hostId, id } = bot
  const hostName = useBotHostLabel(hostId)
  const view = useBotTeams(bot)
  const signIn = useConnectorConnect(hostId, 'teams', TRIP)
  // The company a sign-in here proved: it can be another than the row's.
  const [provedId, setProvedId] = useState<string | null>(null)
  const setup = signIn.status === 'linked' ? signIn.link.teamsSetup : undefined
  const signedInTo = setup?.botId === id ? setup.company.companyId : null
  if (signedInTo && signedInTo !== provedId) {
    setProvedId(signedInTo)
  }
  const companyId = provedId ?? openedOn ?? null
  const step = teamsSetupStep(view, signIn, companyId)
  const company = step.kind === 'company' ? step.company : null
  const [looks, setLooks] = useState(0)
  const ranOut = useBotTeamsWait(
    bot,
    company && teamsStateMoves(company),
    view.status === 'ready'
      ? `${looks} ${view.companies.map((entry) => `${entry.companyId} ${entry.state} ${entry.needsOwner}`).join()}`
      : null
  )

  const signInAgain = (switchAccount = false): void =>
    void startTeamsSetup(hostId, id, {
      bot: { hostId, id },
      destination: 'regular',
      switchAccount,
      owner: TRIP
    })
  const closeButton = (
    <Button variant="ghost" onClick={onClose}>
      {t('bots.teams.setup.close', 'Close')}
    </Button>
  )
  const microsoftButton = (
    label: string,
    switchAccount?: boolean,
    variant: 'default' | 'outline' = 'default'
  ): React.JSX.Element => (
    <Button
      variant={variant}
      autoFocus={variant === 'default'}
      onClick={() => signInAgain(switchAccount)}
    >
      {label}
      <ExternalLink />
    </Button>
  )
  const tryAgain = t('bots.teams.setup.retry', 'Try again')
  const workAccount = t(
    'bots.teams.problem.signInNext',
    'Use your work account. If you did, your admin may have limited Orca to certain people: ask them to add you.'
  )

  const saved = botTeamsCompanies(bot).find((entry) => entry.companyId === companyId)
  const domain = saved?.domain
  const signedOut =
    (step.kind === 'failed' || step.kind === 'sign-in-failed') && signedOutHere(step, hostName)
  if (signedOut) {
    return (
      <OrcaCloudSignInDialogBody
        title={title}
        reason={orcaCloudSignInReason('teams')}
        onCancel={onClose}
        onSignedIn={() => {
          cancelConnectorConnect(hostId, 'teams', TRIP)
          return refreshBotTeams(bot)
        }}
      />
    )
  }

  const checkAgain = (message: string, code?: string): React.JSX.Element => (
    <>
      <p className="text-sm text-muted-foreground">{message}</p>
      <DialogFooter>
        {closeButton}
        {code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
          <BotHostSignInButton bot={bot} onClose={onClose} />
        ) : isTeamsRefusalFinal(code) ? null : (
          <Button
            onClick={() => {
              cancelConnectorConnect(hostId, 'teams', TRIP)
              void refreshBotTeams(bot)
            }}
          >
            {tryAgain}
          </Button>
        )}
      </DialogFooter>
    </>
  )

  const body = ((): React.JSX.Element => {
    if (company && ranOut) {
      return (
        <>
          <p className="text-sm text-muted-foreground">
            {t('bots.teams.setup.nothingNew', 'Nothing new from Teams yet.')}
          </p>
          <DialogFooter>
            {closeButton}
            <Button onClick={() => setLooks(looks + 1)}>
              {t('bots.lark.setup.checkAgain', 'Check again')}
            </Button>
          </DialogFooter>
        </>
      )
    }
    switch (step.kind) {
      case 'checking':
        return (
          <TeamsProgressLine muted>
            {t('bots.teams.setup.checking', 'Checking Teams…')}
          </TeamsProgressLine>
        )
      case 'failed':
        return checkAgain(botTeamsErrorMessage(step.code, hostName), step.code)
      case 'prepare':
        return (
          <>
            <TeamsHowItLooks bot={bot} />
            <DialogFooter>
              {closeButton}
              {microsoftButton(t('bots.teams.setup.continue', 'Continue with Microsoft'))}
            </DialogFooter>
          </>
        )
      case 'sign-in':
        return (
          <TeamsSignInWaiting
            name={name}
            allowUrl={step.allowUrl}
            workAccount={workAccount}
            onCancel={() => cancelConnectorConnect(hostId, 'teams', TRIP)}
          />
        )
      case 'sign-in-failed':
        if (step.code === 'not_the_maker') {
          return (
            <>
              <TeamsNotTheMaker name={name} domain={domain} code={step.code} />
              <DialogFooter>
                {closeButton}
                {microsoftButton(
                  t('bots.teams.problem.anotherAccount', 'Use another account'),
                  true
                )}
              </DialogFooter>
            </>
          )
        }
        return isTeamsHostError(step.code, hostName) ? (
          checkAgain(botTeamsErrorMessage(step.code, hostName), step.code)
        ) : (
          <>
            <TeamsProblem
              headline={t('bots.teams.problem.signIn', 'The Microsoft sign-in didn’t finish.')}
              next={workAccount}
              code={step.code}
            />
            <DialogFooter>
              {closeButton}
              {microsoftButton(tryAgain, true)}
            </DialogFooter>
          </>
        )
      case 'company':
        return (
          <TeamsCompanyStep
            bot={bot}
            company={step.company}
            domain={domain}
            closeButton={closeButton}
            signInButton={microsoftButton}
            checkAgain={checkAgain}
            onClose={onClose}
          />
        )
    }
  })()
  const done = company?.state === 'installed' && !company.needsOwner
  return (
    <>
      <ConnectorSetupHeader
        connector={TEAMS}
        title={done ? t('bots.teams.done.title', '{{name}} is in Teams', { name }) : title}
        intro={connectorSetupFor(bot, hostName)}
        line={
          !domain || !company
            ? undefined
            : done
              ? t('bots.teams.done.at', 'at {{company}}', { company: domain })
              : t('bots.teams.setup.signedInAt', 'signed in at {{company}}', { company: domain })
        }
        done={done}
      />
      <div className="space-y-4">{body}</div>
    </>
  )
}

export function BotTeamsSetupDialog({
  bot,
  companyId,
  onClose
}: {
  bot: Bot
  /** The company of the row it was opened from; none begins in another one. */
  companyId?: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const aside = useSetupStepAside()
  const { hostId } = bot
  const waiting = useConnectorConnect(hostId, 'teams', TRIP).status === 'waiting'
  // An "Open Orca" return lands here.
  useConnectorSetupOpen('teams', true)
  // Closed or replaced by another assistant's, it stops listening for a sign-in still in the browser.
  useEffect(() => () => cancelConnectorConnect(hostId, 'teams', TRIP), [hostId])
  const title = t('bots.teams.setup.title', 'Connect Microsoft Teams')
  return (
    <ConnectorSetupDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      aside={aside}
      connector={TEAMS}
      service="Microsoft Teams"
      botName={bot.name}
      waiting={waiting}
    >
      <OrcaCloudSignInGate
        hostId={hostId}
        title={title}
        reason={orcaCloudSignInReason('teams')}
        onCancel={onClose}
        resume={() => refreshBotTeams(bot)}
      >
        <TeamsSetupFlow bot={bot} companyId={companyId} title={title} onClose={onClose} />
      </OrcaCloudSignInGate>
    </ConnectorSetupDialog>
  )
}
