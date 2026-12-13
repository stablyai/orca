// Settings › MCP servers, Orca Cloud part: the servers Orca Cloud gives its runs (the team's and yours) and
// this computer's servers synced into running cloud workspaces. It used to be its own page under Orca Cloud;
// one MCP page with a scope on every item replaces it (.context/cloud/specs/settings-scopes.md).
import { Fragment } from 'react'
import { useOrcaAccountKey } from '@/hooks/use-orca-account-key'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { CloudMcpSyncSection } from '../../runtime-environments/cloud-mcp/CloudMcpSyncSection'
import { SettingsGroupHeader } from '../../section-layout/SettingsGroup'
import { OrcaCloudMcpServersView, useRunningOrcaCloudWorkspaces } from '../OrcaCloudMcpServersPane'
import { OrcaCloudMcpServerList } from './OrcaCloudMcpServerList'
import { useOrcaCloudMcp } from './use-orca-cloud-mcp'
import { MCP_SERVERS_ORCA_CLOUD_ANCHOR } from '../orca-cloud-settings-anchors'

function OrcaCloudPart(): React.JSX.Element | null {
  const t = useTranslate()
  const cloud = useOrcaCloudMcp()
  const { workspaces, retry } = useRunningOrcaCloudWorkspaces()
  // The sync reaches only an awake workspace; with none running there is nothing to choose here.
  const hasSync = workspaces === 'failed' || (Array.isArray(workspaces) && workspaces.length > 0)
  return (
    <div className="space-y-6">
      <OrcaCloudMcpServerList cloud={cloud} />
      {hasSync ? (
        <div className="space-y-3">
          <SettingsGroupHeader
            title={t('settings.mcpServers.cloudSync.title', 'Synced to running cloud workspaces')}
            description={t(
              'settings.mcpServers.cloudSync.description',
              'Servers from Claude and Codex on this computer, copied into each cloud workspace while it runs.'
            )}
          />
          <OrcaCloudMcpServersView
            workspaces={workspaces}
            onRetry={retry}
            renderSync={(workspace, onlyOne) => (
              <CloudMcpSyncSection
                environmentId={workspace.environmentId}
                defaultExpanded={onlyOne}
              />
            )}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * Only on a desktop signed in to Orca Cloud: signed out, the page is upstream's. The anchor stays so an
 * old link still lands on the page. Remounts on a team switch so no team sees another's servers.
 */
export function McpServersOrcaCloudPart(): React.JSX.Element {
  const available = useOrcaCloudApiAvailable()
  const connected = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'connected')
  const accountKey = useOrcaAccountKey()
  return (
    <div
      id={MCP_SERVERS_ORCA_CLOUD_ANCHOR}
      // Hidden when there's nothing to show, so it adds no gap under the host's servers.
      className={available && connected ? 'scroll-mt-4' : 'hidden'}
    >
      {available && connected ? (
        <Fragment key={accountKey}>
          <OrcaCloudPart />
        </Fragment>
      ) : null}
    </div>
  )
}
