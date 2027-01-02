import { ExternalLink } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { FailedDetailsRereadNotice } from '@/components/github-item-dialog/load-item-details/failed-details-reread'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { GitHubProjectViewError } from '#shared/github/projects/project-result-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  buildRemediation,
  isGhAuthError,
  showCopyError,
  useGhAuthDiagnostic
} from '../auth-errors/GhAuthErrorHelp'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'

/** Stays mounted beside the rows, so it can come and go without touching an open cell. */
export function ProjectRefreshFailedNotice({
  failure,
  host,
  sourceTarget,
  retrying,
  onRetry
}: {
  failure: { error: GitHubProjectViewError; totalCount?: number } | null
  host: string
  sourceTarget: RuntimeClientTarget
  retrying: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const authError = failure && isGhAuthError(failure.error) ? failure.error : null
  const diag = useGhAuthDiagnostic(authError, host, sourceTarget)
  const errorMessage = failure
    ? projectViewErrorMessage(failure.error, { host, totalCount: failure.totalCount }, t)
    : undefined
  const line =
    authError && errorMessage
      ? buildRemediation(errorMessage, authError.type, diag, host, t).line
      : undefined
  const action = line?.action
  return (
    // Leaving an open cell saves it, and a save that fails too would drop the typed text.
    <div className="shrink-0" onMouseDown={(event) => event.preventDefault()}>
      <FailedDetailsRereadNotice
        reread={{ failed: failure !== null, failedAgain: false, retrying }}
        className="border-t px-3 py-1.5"
        onRetry={onRetry}
        failedMessage={
          line?.message ?? t('projectViews.refreshFailed', "Couldn't refresh from GitHub.")
        }
        reason={line?.reason ?? errorMessage}
        action={
          !action ? null : 'docsUrl' in action ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => openAppHttpLink(action.docsUrl, { destination: 'system' })}
            >
              <ExternalLink />
              {t('auto.components.github.project.GhAuthErrorHelp.baa006f9af', 'Docs')}
            </Button>
          ) : (
            <CopyTextButton
              text={action.command}
              title={action.command}
              label={action.label}
              showLabel
              onCopyError={showCopyError}
            />
          )
        }
      />
    </div>
  )
}
