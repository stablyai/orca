import { RemoteBrowserNewTabPage } from '../../new-tab/remote-browser-new-tab-page'
import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'
import { useServerBrowserPageProfileId } from '../profile-routing/use-server-browser-page-profile-id'

/** What a server's page shows in place of its guest: the unavailable notice or its new tab page. */
export function ClientHostedBrowserPageStandIn({
  unavailable,
  showNewTab,
  runtimeEnvironmentId,
  worktreeId,
  browserPageId,
  reopenUrl,
  placementHostClientId,
  onRetry,
  onOpenUrl
}: {
  unavailable: boolean
  showNewTab: boolean
  runtimeEnvironmentId: string
  worktreeId: string
  browserPageId: string
  reopenUrl: string
  placementHostClientId: string | null
  onRetry: () => Promise<void>
  onOpenUrl: (url: string) => void
}): React.JSX.Element | null {
  const browserProfileId = useServerBrowserPageProfileId(browserPageId)
  if (unavailable) {
    return (
      <ClientHostedBrowserUnavailableNotice
        browserPageId={browserPageId}
        runtimeEnvironmentId={runtimeEnvironmentId}
        worktreeId={worktreeId}
        reopenUrl={reopenUrl}
        placementHostClientId={placementHostClientId}
        onRetry={onRetry}
      />
    )
  }
  return (
    <RemoteBrowserNewTabPage
      browserPageId={browserPageId}
      blank={showNewTab}
      worktreeId={worktreeId}
      onOpenUrl={onOpenUrl}
      serversElsewhere
      importProfileId={browserProfileId}
      importClientHostedPage={{ environmentId: runtimeEnvironmentId, browserPageId }}
    />
  )
}
