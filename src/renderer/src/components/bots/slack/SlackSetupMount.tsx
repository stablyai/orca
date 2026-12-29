import { Suspense, useEffect } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import {
  isWorkspaceSelected,
  type WorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import { useAppStore } from '@/store'
import { ConnectorSetupLoadingDialog } from '../connectors/ConnectorSetupLoadingDialog'
import {
  closeSlackSetup,
  transferSlackSetupToBrowserWorkspace,
  useSlackSetupRequest
} from './slack-setup-request'

const BotSlackSetupDialog = lazyWithRetry(() =>
  import('./BotSlackSetupDialog').then((module) => ({ default: module.BotSlackSetupDialog }))
)

function SlackSetupWorkspaceGuard({
  requestKey,
  workspace
}: {
  requestKey: number
  workspace: WorkspaceSelection
}): null {
  const stillHere = useAppStore(
    (state) => state.activeView === 'terminal' && isWorkspaceSelected(state, workspace)
  )
  useEffect(() => {
    if (!stillHere) {
      closeSlackSetup(requestKey)
    }
  }, [requestKey, stillHere])
  return null
}

/** Setup survives the switch from Settings or the bot page to the browser tab. */
export function SlackSetupMount(): React.JSX.Element | null {
  const t = useTranslate()
  const request = useSlackSetupRequest()
  if (!request) {
    return null
  }
  return (
    <>
      <Suspense
        fallback={
          <ConnectorSetupLoadingDialog
            title={t('bots.slack.setupTitle', 'Set up Slack')}
            onCancel={() => closeSlackSetup(request.key)}
          />
        }
      >
        <BotSlackSetupDialog
          key={request.key}
          bot={request.bot}
          teamId={request.teamId}
          open
          onOpenChange={(open) => {
            if (!open) {
              closeSlackSetup(request.key)
            }
          }}
          onLocalBrowserOpen={(opening, cancel) =>
            transferSlackSetupToBrowserWorkspace(request.key, opening, cancel)
          }
        />
      </Suspense>
      {request.workspace && (
        <SlackSetupWorkspaceGuard requestKey={request.key} workspace={request.workspace} />
      )}
    </>
  )
}
