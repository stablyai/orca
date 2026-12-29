// @protected-copy: a Microsoft sign-in the person starts from Teams
// "It's me" in Teams: links the Microsoft account of whoever pressed it to this computer's Orca account.
import React, { useEffect } from 'react'
import { CircleCheck, ExternalLink } from 'lucide-react'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import {
  cancelConnectorConnect,
  startTeamsLinkMe,
  useConnectorConnect
} from '@/lib/connector-connect-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ConnectWaiting, ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { botTeamsErrorMessage, isTeamsHostError } from './bot-teams-copy'
import { closeTeamsItsMe } from './teams-its-me-open'
import { TeamsProblem } from './TeamsSetupParts'

const TEAMS = { id: 'teams', Icon: TeamsIcon } as const
const TRIP = 'teams-its-me'

function TeamsItsMeFlow({ pressed, title }: { pressed: string; title: string }): React.JSX.Element {
  const t = useTranslate()
  const signIn = useConnectorConnect(LOCAL_EXECUTION_HOST_ID, 'teams', TRIP)
  const closeButton = (
    <Button variant="ghost" onClick={closeTeamsItsMe}>
      {t('bots.teams.setup.close', 'Close')}
    </Button>
  )
  const body = ((): React.JSX.Element => {
    switch (signIn.status) {
      case 'idle':
        return (
          <>
            <p className="text-sm">
              {t(
                'bots.teams.itsMe.which',
                'Sign in with the account you use in Teams at the company where you pressed It’s me. It is linked to your Orca account.'
              )}
            </p>
            <DialogFooter>
              {closeButton}
              <Button autoFocus onClick={() => void startTeamsLinkMe(pressed, TRIP)}>
                {t('bots.teams.setup.continue', 'Continue with Microsoft')}
                <ExternalLink />
              </Button>
            </DialogFooter>
          </>
        )
      case 'waiting':
        return (
          <ConnectWaiting
            label={t('bots.teams.setup.waiting', 'Finish signing in to Microsoft in your browser…')}
            onCancel={() => cancelConnectorConnect(LOCAL_EXECUTION_HOST_ID, 'teams', TRIP)}
          />
        )
      case 'failed':
        return isTeamsHostError(signIn.error, null) ? (
          <>
            <p role="alert" className="text-sm text-muted-foreground">
              {botTeamsErrorMessage(signIn.error, null)}
            </p>
            <DialogFooter>{closeButton}</DialogFooter>
          </>
        ) : (
          <>
            <TeamsProblem
              headline={t('bots.teams.problem.signIn', 'The Microsoft sign-in didn’t finish.')}
              next={t(
                'bots.teams.itsMe.again',
                'Each It’s me works once and for ten minutes. Press it again in Teams.'
              )}
              code={signIn.error}
            />
            <DialogFooter>{closeButton}</DialogFooter>
          </>
        )
      case 'linked':
        return (
          <>
            <p className="flex items-center gap-2 text-sm">
              <CircleCheck className="size-4 shrink-0" />
              {t('bots.teams.itsMe.goBack', 'Go back to Teams and ask again.')}
            </p>
            <DialogFooter>
              <Button autoFocus onClick={closeTeamsItsMe}>
                {t('bots.teams.done.finish', 'Done')}
              </Button>
            </DialogFooter>
          </>
        )
    }
  })()
  const done = signIn.status === 'linked'
  return (
    <>
      <ConnectorSetupHeader
        connector={TEAMS}
        title={done ? t('bots.teams.itsMe.done', 'Your Microsoft account is connected') : title}
        intro={done ? '' : t('bots.teams.itsMe.why', 'so your assistants know you in Teams')}
        done={done}
      />
      <div className="space-y-4">{body}</div>
    </>
  )
}

export function TeamsItsMeDialog({ pressed }: { pressed: string }): React.JSX.Element {
  const t = useTranslate()
  const title = t('bots.teams.itsMe.title', 'Connect your Microsoft account')
  useConnectorSetupOpen('teams', true)
  useEffect(() => () => cancelConnectorConnect(LOCAL_EXECUTION_HOST_ID, 'teams', TRIP), [])
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeTeamsItsMe())}>
      <DialogContent surface="security" scrollable className="sm:max-w-lg">
        <TeamsItsMeFlow pressed={pressed} title={title} />
      </DialogContent>
    </Dialog>
  )
}
