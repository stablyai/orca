// @protected-copy: a sign-in the person starts from Slack or Teams
// Links the Slack or Microsoft account of whoever pressed "Link Orca account" to the Orca account here.
import React from 'react'
import { CircleCheck, ExternalLink } from 'lucide-react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  cancelConnectorConnect,
  useConnectorConnect
} from '@/lib/bots/connectors/connector-connect-state'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import {
  botTeamsErrorMessage,
  isTeamsHostError,
  isTeamsRefusalFinal
} from '../teams/bot-teams-copy'
import { TeamsProblem } from '../teams/TeamsSetupParts'
import {
  ACCOUNT_LINK_TRIP,
  closeAccountLink,
  returnAccountLinkFocus,
  startAccountLink,
  type AccountLink
} from './account-link-open'
import { ConnectWaiting, ConnectorSetupHeader } from './connector-connect-parts'
import { connectorTripErrorMessage } from './connector-trip-copy'
import { OrcaCloudSignInDialogBody, orcaCloudSignInReason } from './orca-cloud-sign-in'
import { useOrcaCloudNeedsSignIn } from './orca-cloud-signed-out'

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

function useAccountLinkWords(link: AccountLink, hostEmail: string | undefined): AccountLinkWords {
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
        'Sign in with the account you use in Teams at the company where you pressed Link Orca account. It will be linked to your Orca account.'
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
  const whose =
    link.hostId !== LOCAL_EXECUTION_HOST_ID
      ? t(
          'bots.slack.link.toHost',
          'It will be linked to {{email}}, the Orca account {{host}} is signed in to.',
          { email: hostEmail ?? '…', host: hostName }
        )
      : email
        ? t('bots.slack.link.toNamed', 'It will be linked to your Orca account {{email}}.', {
            email
          })
        : t('bots.slack.link.to', 'It will be linked to your Orca account.')
  return {
    Icon: SlackIcon,
    title: t('bots.slack.link.title', 'Link your Slack account'),
    why: t('bots.slack.link.why', 'so your bots know you in Slack'),
    which: `${where}\n${whose}`,
    next: t('bots.slack.link.continue', 'Continue with Slack'),
    waiting: t('bots.slack.link.waiting', 'Finish signing in to Slack in your browser…'),
    stopped: t('bots.slack.link.stopped', 'This link is no longer valid.'),
    again: t(
      'bots.slack.link.again',
      'Each Link Orca account button works once. Ask your bot again in Slack to get a new one.'
    ),
    goBack: t('bots.slack.link.goBack', 'Go back to Slack and ask again.'),
    done: t('bots.slack.link.done', 'Your Slack account is linked'),
    error: (code) =>
      !link.team && (code === 'expired' || code === 'invalid_request')
        ? null
        : connectorTripErrorMessage('slack', code, hostName)
  }
}

export function AccountLinkDialog({ link }: { link: AccountLink }): React.JSX.Element {
  const t = useTranslate()
  const { hostId, source } = link
  const paired = hostId !== LOCAL_EXECUTION_HOST_ID
  const hostAccount = useBotHostOrcaAccount(hostId, paired)
  const accountId = paired ? hostAccount?.userId : link.account
  const words = useAccountLinkWords(link, hostAccount?.email)
  const signIn = useConnectorConnect(hostId, source, ACCOUNT_LINK_TRIP)
  useConnectorSetupOpen(source, true)
  // A sign-in Orca Cloud refuses too, which only signing in again fixes.
  const needsSignIn = useOrcaCloudNeedsSignIn() && !paired
  const closeButton = (
    <Button variant="ghost" onClick={closeAccountLink}>
      {t('bots.teams.setup.close', 'Close')}
    </Button>
  )
  // Back to where the account is named; also from a failure, which it may have changed since.
  const stop = (): void => cancelConnectorConnect(hostId, source, ACCOUNT_LINK_TRIP)
  const body = ((): React.JSX.Element => {
    switch (signIn.status) {
      case 'idle':
        return (
          <>
            <p className="text-sm break-words whitespace-pre-line">{words.which}</p>
            <DialogFooter>
              {closeButton}
              <Button
                autoFocus
                disabled={!accountId}
                onClick={() => (accountId ? void startAccountLink(link, accountId) : undefined)}
              >
                {words.next}
                <ExternalLink />
              </Button>
            </DialogFooter>
          </>
        )
      case 'waiting':
        return (
          <ConnectWaiting
            label={
              signIn.starting ? t('bots.slack.setup.checking', 'Checking Slack…') : words.waiting
            }
            onCancel={stop}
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
              {error === null || isTeamsRefusalFinal(signIn.error) ? null : (
                <Button autoFocus onClick={stop}>
                  {t('bots.teams.setup.retry', 'Try again')}
                </Button>
              )}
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
      <DialogContent
        surface="security"
        scrollable
        className="sm:max-w-lg"
        onCloseAutoFocus={returnAccountLinkFocus}
      >
        {needsSignIn ? (
          <OrcaCloudSignInDialogBody
            title={words.title}
            reason={orcaCloudSignInReason(source)}
            onCancel={closeAccountLink}
            onSignedIn={() => refreshBotHost(hostId)}
          />
        ) : (
          <>
            <ConnectorSetupHeader
              connector={{ id: source, Icon: words.Icon }}
              title={done ? words.done : words.title}
              intro={done ? '' : words.why}
              done={done}
            />
            <div className="space-y-4">{body}</div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
