import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { ConnectorSetupLoadingDialog } from '../connectors/ConnectorSetupLoadingDialog'
import { useTeamsItsMe } from './teams-its-me-open'
import { teamsSetup } from './teams-setup-request'

const BotTeamsSetupDialog = lazyWithRetry(() =>
  import('./BotTeamsSetupDialog').then((module) => ({ default: module.BotTeamsSetupDialog }))
)
const TeamsUpdateDialog = lazyWithRetry(() =>
  import('./TeamsUpdateDialog').then((module) => ({ default: module.TeamsUpdateDialog }))
)
const TeamsItsMeDialog = lazyWithRetry(() =>
  import('./TeamsItsMeDialog').then((module) => ({ default: module.TeamsItsMeDialog }))
)
const TeamsLeftoverDialog = lazyWithRetry(() =>
  import('./TeamsLeftoverDialog').then((module) => ({ default: module.TeamsLeftoverDialog }))
)

/** Teams' dialogs at the app root: one from Orca, and the one Teams itself opens. */
export function TeamsSetupMount(): React.JSX.Element {
  const itsMe = useTeamsItsMe()
  return (
    <>
      <TeamsBotDialog />
      {itsMe ? (
        <Suspense fallback={null}>
          <TeamsItsMeDialog key={itsMe} pressed={itsMe} />
        </Suspense>
      ) : null}
    </>
  )
}

function TeamsBotDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const request = teamsSetup.useRequest()
  // As listed now: a sign-in saves the company's name with the bot while this is open.
  const listed = useBots(Boolean(request)).find((bot) => request && isSameBot(bot, request.bot))
  if (!request) {
    return null
  }
  const close = (): void => teamsSetup.close(request.key)
  return (
    <Suspense
      fallback={
        <ConnectorSetupLoadingDialog
          title={t('bots.teams.setup.title', 'Connect Microsoft Teams')}
          onCancel={close}
        />
      }
    >
      {request.left ? (
        <TeamsLeftoverDialog
          key={request.key}
          bot={request.bot}
          {...request.left}
          onClose={close}
        />
      ) : request.update && request.companyId ? (
        <TeamsUpdateDialog
          key={request.key}
          bot={listed ?? request.bot}
          companyId={request.companyId}
          onClose={close}
        />
      ) : (
        <BotTeamsSetupDialog
          key={request.key}
          bot={listed ?? request.bot}
          companyId={request.companyId}
          onClose={close}
        />
      )}
    </Suspense>
  )
}
