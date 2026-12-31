// @protected-copy: drawn inside the security-surface setup dialog
// Where a company's setup stands, and what whoever acts next has to do.
import React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openConnectorPageByDefault } from '@/lib/bots/connectors/connector-page-browser-open'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { ConnectorTryIt } from '../connectors/ConnectorTryIt'
import { TEAMS_ADMIN_APPS_URL, TEAMS_URL, teamsNeedsOwnerNote } from './bot-teams-copy'
import {
  TeamsAdminMessage,
  TeamsConsentMessage,
  TeamsProblem,
  TeamsProgressLine,
  TeamsSaveFileButton
} from './TeamsSetupParts'
import { teamsOwnerCounts } from './teams-setup-step'

function TeamsPageButton({
  bot,
  url,
  variant = 'default',
  children
}: {
  bot: Bot
  url: string
  variant?: 'default' | 'outline'
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Button
      variant={variant}
      autoFocus={variant === 'default'}
      onClick={() => void openConnectorPageByDefault('cloud', bot, url)}
    >
      {children}
      <ExternalLink />
    </Button>
  )
}

type StoppedState = Extract<
  ConnectorBotTeamsCompany['state'],
  'blocked' | 'declined' | 'broken' | 'failed'
>

function TeamsCompanyProblem({
  name,
  state,
  domain,
  closeButton,
  signInButton
}: {
  name: string
  state: StoppedState
  domain: string | undefined
  closeButton: React.JSX.Element
  signInButton: (label: string) => React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  switch (state) {
    case 'blocked':
    case 'declined':
      return (
        <>
          <TeamsProblem
            headline={
              domain
                ? t(
                    'bots.teams.problem.blocked',
                    '{{name}} was blocked or removed in Teams at {{company}}.',
                    { name, company: domain }
                  )
                : t(
                    'bots.teams.problem.blockedUnnamed',
                    '{{name}} was blocked or removed in Teams.',
                    { name }
                  )
            }
            next={t('bots.teams.problem.blockedNext', 'Only your Teams admin can allow it again.')}
          />
          <TeamsAdminMessage
            text={() =>
              t(
                'bots.teams.problem.blockedMessage',
                'Please allow the assistant {{name}} again in the Teams admin center, under Manage apps.',
                { name }
              )
            }
          />
          <DialogFooter>{closeButton}</DialogFooter>
        </>
      )
    case 'broken':
      return (
        <>
          <TeamsProblem
            headline={
              domain
                ? t(
                    'bots.teams.problem.broken',
                    '{{name}}’s identity at {{company}} is gone or no longer trusts Orca.',
                    { name, company: domain }
                  )
                : t(
                    'bots.teams.problem.brokenUnnamed',
                    '{{name}}’s identity at Microsoft is gone or no longer trusts Orca.',
                    { name }
                  )
            }
            next={t(
              'bots.teams.problem.brokenNext',
              'Someone changed it in Microsoft Entra. Set {{name}} up again to fix it.',
              { name }
            )}
            code={state}
          />
          <DialogFooter>
            {closeButton}
            {signInButton(t('bots.teams.problem.setUpAgain', 'Set up again'))}
          </DialogFooter>
        </>
      )
    case 'failed':
      return (
        <>
          <TeamsProblem
            headline={t(
              'bots.teams.problem.failed',
              'Microsoft didn’t answer while {{name}} was made.',
              { name }
            )}
            next={t(
              'bots.teams.problem.failedNext',
              'Nothing is lost. Try again to go on from there. If it keeps failing, disconnect and set {{name}} up again.',
              { name }
            )}
            code={state}
          />
          <DialogFooter>
            {closeButton}
            {signInButton(t('bots.teams.setup.retry', 'Try again'))}
          </DialogFooter>
        </>
      )
  }
}

function TeamsPublished({
  bot,
  url,
  closeButton
}: {
  bot: Bot
  url: string
  closeButton: React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <p className="text-sm">
        {t(
          'bots.teams.published.add',
          '{{name}} is published. Add it to a team, or write to it directly.',
          { name: bot.name }
        )}
      </p>
      <p className="text-sm text-muted-foreground">
        {t(
          'bots.teams.published.cantAdd',
          'Can’t find it, or can’t add it? Your Teams admin has to make {{name}} available to people, and in some companies only a team’s owner may add apps.',
          { name: bot.name }
        )}
      </p>
      <p className="text-sm text-muted-foreground">
        {t(
          'bots.teams.published.wait',
          '{{name}} may not answer right away. Teams can take up to a day to make a new app work for everyone.',
          { name: bot.name }
        )}
      </p>
      <DialogFooter>
        {closeButton}
        <TeamsPageButton bot={bot} url={url}>
          {t('bots.teams.openInTeams', 'Open in Teams')}
        </TeamsPageButton>
      </DialogFooter>
    </>
  )
}

/** Over a step: what the assistant's owner has to do too. The owner does it here; a teammate asks them. */
function TeamsOwnerNote({
  bot,
  signInButton
}: {
  bot: Bot
  signInButton: CompanyStepProps['signInButton']
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <p className="text-sm">{teamsNeedsOwnerNote(bot).full}</p>
      {bot.shareViewer
        ? null
        : signInButton(t('bots.teams.setup.continue', 'Continue with Microsoft'), false, 'outline')}
    </div>
  )
}

type CompanyStepProps = Parameters<typeof TeamsCompanyWork>[0]

export function TeamsCompanyStep(props: CompanyStepProps): React.JSX.Element {
  const t = useTranslate()
  const { bot, company, closeButton, signInButton } = props
  const { state, needsOwner } = company
  if (needsOwner && state === 'installed') {
    return (
      <>
        <p className="text-sm">{teamsNeedsOwnerNote(bot).full}</p>
        <DialogFooter>
          {closeButton}
          {bot.shareViewer
            ? null
            : signInButton(t('bots.teams.setup.continue', 'Continue with Microsoft'))}
        </DialogFooter>
      </>
    )
  }
  return (
    <>
      {needsOwner && teamsOwnerCounts(state, bot) ? (
        <TeamsOwnerNote bot={bot} signInButton={signInButton} />
      ) : null}
      <TeamsCompanyWork {...props} />
    </>
  )
}

function TeamsCompanyWork({
  bot,
  company: { companyId, state, actionUrl },
  domain,
  closeButton,
  signInButton,
  checkAgain,
  onClose
}: {
  bot: Bot
  company: ConnectorBotTeamsCompany
  /** What the company is called; unknown until somebody of it signed in here. */
  domain: string | undefined
  closeButton: React.JSX.Element
  signInButton: (
    label: string,
    switchAccount?: boolean,
    variant?: 'default' | 'outline'
  ) => React.JSX.Element
  checkAgain: (message: string) => React.JSX.Element
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { name } = bot
  const comeBack = (
    <p className="text-sm text-muted-foreground">
      {t(
        'bots.teams.admin.comeBack',
        'You can close this window and come back here once they have.'
      )}
    </p>
  )
  switch (state) {
    case 'consent':
      return (
        <>
          <p className="text-sm">
            {domain
              ? t(
                  'bots.teams.consent.ask',
                  'A Microsoft admin at {{company}} has to allow Orca once, for everyone there.',
                  { company: domain }
                )
              : t(
                  'bots.teams.consent.askUnnamed',
                  'A Microsoft admin of your company has to allow Orca once, for everyone there.'
                )}
          </p>
          {actionUrl ? <TeamsConsentMessage name={name} link={actionUrl} /> : null}
          {comeBack}
          <DialogFooter>{closeButton}</DialogFooter>
        </>
      )
    case 'allowed':
      return (
        <>
          <p className="text-sm">
            {domain
              ? t(
                  'bots.teams.allowed.signIn',
                  'Orca is allowed at {{company}}. Sign in once more to make {{name}}.',
                  { company: domain, name }
                )
              : t(
                  'bots.teams.allowed.signInUnnamed',
                  'Your company allows Orca. Sign in once more to make {{name}}.',
                  { name }
                )}
          </p>
          <DialogFooter>
            {closeButton}
            {signInButton(t('bots.teams.setup.continue', 'Continue with Microsoft'))}
          </DialogFooter>
        </>
      )
    case 'making':
      return (
        <TeamsProgressLine muted>
          {t('bots.teams.making', 'Making {{name}} in Teams…', { name })}
        </TeamsProgressLine>
      )
    case 'review':
      return (
        <>
          <TeamsProgressLine>
            {t('bots.teams.review.waiting', 'Waiting for your Teams admin…')}
          </TeamsProgressLine>
          <TeamsAdminMessage
            link={actionUrl ?? TEAMS_ADMIN_APPS_URL}
            text={(link) =>
              t(
                'bots.teams.review.message',
                'Please publish the assistant {{name}} for Microsoft Teams: {{link}}\nIf our company blocks new apps, please also make it available to people.\nIt reads messages only in teams and chats it is added to.',
                { name, link }
              )
            }
          />
          {comeBack}
          <DialogFooter>{closeButton}</DialogFooter>
        </>
      )
    case 'upload':
      return (
        <>
          <p className="text-sm">
            {domain
              ? t(
                  'bots.teams.upload.send',
                  '{{company}} doesn’t take apps from people directly. Send this file to your Teams admin, who uploads it under Manage apps.',
                  { company: domain }
                )
              : t(
                  'bots.teams.upload.sendUnnamed',
                  'Your company doesn’t take apps from people directly. Send this file to your Teams admin, who uploads it under Manage apps.'
                )}
          </p>
          <TeamsAdminMessage
            text={() =>
              t(
                'bots.teams.upload.message',
                'Please upload the attached app, the assistant {{name}}, in the Teams admin center under Manage apps.\nThen publish it, so that people can add it.\nIt reads messages only in teams and chats it is added to.',
                { name }
              )
            }
          />
          <DialogFooter>
            {closeButton}
            <TeamsSaveFileButton bot={bot} companyId={companyId} />
          </DialogFooter>
        </>
      )
    case 'published':
      return <TeamsPublished bot={bot} url={actionUrl ?? TEAMS_URL} closeButton={closeButton} />
    case 'installed':
      // Who can ask is edited later on the connector's page, not here.
      return (
        <>
          <ConnectorTryIt
            heading={t('bots.teams.done.tryIt', 'Mention @{{name}} in any channel it is in', {
              name
            })}
            ways={[
              {
                key: 'mention',
                shown: t('bots.teams.done.example', '@{{name}} summarize this thread', { name })
              }
            ]}
            note={t('bots.teams.done.direct', 'In a direct message you don’t need to mention it.')}
          />
          <DialogFooter>
            <TeamsPageButton bot={bot} url={TEAMS_URL} variant="outline">
              {t('bots.teams.done.open', 'Open Teams')}
            </TeamsPageButton>
            <Button autoFocus onClick={onClose}>
              {t('bots.teams.done.finish', 'Done')}
            </Button>
          </DialogFooter>
        </>
      )
    case 'blocked':
    case 'declined':
    case 'broken':
    case 'failed':
      return (
        <TeamsCompanyProblem
          name={name}
          state={state}
          domain={domain}
          closeButton={closeButton}
          signInButton={signInButton}
        />
      )
    case 'unknown':
      return checkAgain(t('bots.teams.unknown', 'Orca can’t check {{name}} in Teams.', { name }))
  }
}
