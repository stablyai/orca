// @protected-copy: a sign-in the person starts from Slack or Teams
// Links the Slack or Microsoft account of whoever pressed "Link Orca account" to the Orca account here.
import React from 'react'
import { CircleCheck, ExternalLink } from 'lucide-react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cancelConnectorConnect, useConnectorConnect } from '@/lib/connector-connect-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botTeamsErrorMessage, isTeamsHostError } from '../teams/bot-teams-copy'
import { TeamsProblem } from '../teams/TeamsSetupParts'
import {
  ACCOUNT_LINK_TRIP,
  closeAccountLink,
  startAccountLink,
  type AccountLink
} from './account-link-open'
import { ConnectWaiting, ConnectorSetupHeader } from './connector-connect-parts'
import { connectorTripErrorMessage } from './connector-trip-copy'

type AccountLinkWords = {
  Icon: typeof SlackIcon
  title: string
  why: string
  which: string
  next: string
  waiting: string
  stopped: string
  again: string
  goBack: string
  done: string
  /** Why a sign-in ended, unless pressing again is what helps. */
  error: (code: string) => string | null
}

function useAccountLinkWords(link: AccountLink): AccountLinkWords {
  const t = useTranslate()
  const hostName = useBotHostLabel(link.hostId)
  const email = useAppStoreKey('orcaProfileAuthStatus', (auth) => auth?.cloud?.email)
  if (link.source === 'teams') {
    return {
      Icon: TeamsIcon,
      title: t('bots.teams.itsMe.title', 'Connect your Microsoft account'),
      why: t('bots.teams.itsMe.why', 'so your bots know you in Teams'),
      which: t(
        'bots.teams.itsMe.which',
        'Sign in with the account you use in Teams at the company where you pressed Link Orca account. It is linked to your Orca account.'
      ),
      next: t('bots.teams.setup.continue', 'Continue with Microsoft'),
      waiting: t('bots.teams.setup.waiting', 'Finish signing in to Microsoft in your browser…'),
      stopped: t('bots.teams.problem.signIn', 'The Microsoft sign-in didn’t finish.'),
      again: t(
        'bots.teams.itsMe.again',
        'Each Link Orca account button works once and for ten minutes. Press it again in Teams.'
      ),
      goBack: t('bots.teams.itsMe.goBack', 'Go back to Teams and ask again.'),
      done: t('bots.teams.itsMe.done', 'Your Microsoft account is connected'),
      error: (code) => (isTeamsHostError(code, null) ? botTeamsErrorMessage(code, null) : null)
    }
  }
  const where = link.team
    ? t('bots.slack.link.whichIn', 'Sign in with the account you use in {{place}}.', {
        place: link.team.name
      })
    : t(
        'bots.slack.link.which',
        'Sign in with the account you use in the workspace where you pressed Link Orca account.'
      )
  // A paired server links to its own account, which this window can't name.
  const whose =
    email && link.hostId === LOCAL_EXECUTION_HOST_ID
      ? t('bots.slack.link.toNamed', 'It is linked to your Orca account {{email}}.', { email })
      : t('bots.slack.link.to', 'It is linked to your Orca account.')
  return {
    Icon: SlackIcon,
    title: t('bots.slack.link.title', 'Connect your Slack account'),
    why: t('bots.slack.link.why', 'so your bots know you in Slack'),
    which: `${where}\n${whose}`,
    next: t('bots.slack.link.continue', 'Continue with Slack'),
    waiting: t('bots.slack.link.waiting', 'Finish signing in to Slack in your browser…'),
    stopped: t('bots.slack.link.stopped', 'The Slack sign-in didn’t finish.'),
    again: t(
      'bots.slack.link.again',
      'Each Link Orca account button works once. Ask your bot again in Slack to get a new one.'
    ),
    goBack: t('bots.slack.link.goBack', 'Go back to Slack and ask again.'),
    done: t('bots.slack.link.done', 'Your Slack account is connected'),
    error: (code) =>
      code === 'expired' && !link.team ? null : connectorTripErrorMessage('slack', code, hostName)
  }
}

export function AccountLinkDialog({ link }: { link: AccountLink }): React.JSX.Element {
  const t = useTranslate()
  const { hostId, source } = link
  const words = useAccountLinkWords(link)
  const signIn = useConnectorConnect(hostId, source, ACCOUNT_LINK_TRIP)
  useConnectorSetupOpen(source, true)
  const closeButton = (
    <Button variant="ghost" onClick={closeAccountLink}>
      {t('bots.teams.setup.close', 'Close')}
    </Button>
  )
  const start = (label: string): React.JSX.Element => (
    <Button autoFocus onClick={() => void startAccountLink(link)}>
      {label}
      <ExternalLink />
    </Button>
  )
  const body = ((): React.JSX.Element => {
    switch (signIn.status) {
      case 'idle':
        return (
          <>
            <p className="text-sm break-words whitespace-pre-line">{words.which}</p>
            <DialogFooter>
              {closeButton}
              {start(words.next)}
            </DialogFooter>
          </>
        )
      case 'waiting':
        return (
          <ConnectWaiting
            label={words.waiting}
            onCancel={() => cancelConnectorConnect(hostId, source, ACCOUNT_LINK_TRIP)}
          />
        )
      case 'failed': {
        const error = words.error(signIn.error)
        return (
          <>
            {error === null ? (
              <TeamsProblem headline={words.stopped} next={words.again} code={signIn.error} />
            ) : (
              <p role="alert" className="text-sm text-muted-foreground">
                {error}
              </p>
            )}
            <DialogFooter>
              {closeButton}
              {link.team ? start(t('bots.teams.setup.retry', 'Try again')) : null}
            </DialogFooter>
          </>
        )
      }
      case 'linked':
        return (
          <>
            {link.team ? null : (
              <p className="flex items-center gap-2 text-sm">
                <CircleCheck className="size-4 shrink-0" />
                {words.goBack}
              </p>
            )}
            <DialogFooter>
              <Button autoFocus onClick={closeAccountLink}>
                {t('bots.teams.done.finish', 'Done')}
              </Button>
            </DialogFooter>
          </>
        )
    }
  })()
  const done = signIn.status === 'linked'
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeAccountLink())}>
      <DialogContent surface="security" scrollable className="sm:max-w-lg">
        <ConnectorSetupHeader
          connector={{ id: source, Icon: words.Icon }}
          title={done ? words.done : words.title}
          intro={done ? '' : words.why}
          done={done}
        />
        <div className="space-y-4">{body}</div>
      </DialogContent>
    </Dialog>
  )
}
