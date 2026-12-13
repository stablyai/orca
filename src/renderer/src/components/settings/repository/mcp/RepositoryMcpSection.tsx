// Repository settings' MCP block: the host's MCP servers for this repo where the repo's host serves
// them (`mcp-servers.v1`), else the read-only MCP configs it shows today.
import React from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project } from '../../../../../../shared/project/project-types'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { useSettingsHostLabel } from '../../host-scope/use-host-setting'
import { useMcpCapabilityStatus } from '../../mcp-servers/use-mcp-capability-status'
import { McpConfigSection } from './McpConfigSection'
import { McpRepoServersSection } from './McpRepoServersSection'
import { McpProjectEffectiveGroups } from './McpProjectEffectiveGroups'

export function RepositoryMcpSection({
  repo,
  project = null
}: {
  repo: Repo
  /** The repo's project, for what it sets itself and the Orca Cloud servers it gets. */
  project?: Project | null
}): React.JSX.Element {
  const t = useTranslate()
  // A repo on a legacy SSH relay or nested SSH connection drops host MCP servers at launch, so it
  // shows file-level MCP configs instead of host switches.
  const owner = getRepoExecutionHostId(repo)
  const target =
    repo.connectionId || parseExecutionHostId(owner)?.kind === 'ssh'
      ? null
      : ipcOrRuntimeTargetForHostId(owner)
  const { status: support, retry } = useMcpCapabilityStatus(target)
  const hostName = useSettingsHostLabel(target ?? { kind: 'local' })

  if (target && support === 'checking') {
    return (
      <SettingsGroup title={t('settings.mcpServers.title', 'MCP servers')}>
        <div
          data-settings-row=""
          className="flex items-center gap-2 py-3 text-sm text-muted-foreground"
          role="status"
        >
          <Loader2 className="size-4 animate-spin" />
          <span>{t('settings.mcpServers.loading', 'Reading MCP servers…')}</span>
        </div>
      </SettingsGroup>
    )
  }
  if (target && support === 'unreachable') {
    return (
      <SettingsGroup title={t('settings.mcpServers.title', 'MCP servers')}>
        <div
          data-settings-row=""
          className="flex flex-wrap items-center justify-between gap-3 py-3"
          role="status"
        >
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {t(
              'settings.mcpServers.unreachable',
              'Can’t reach {{host}}. Check that it’s online and connected, then try again.',
              { host: hostName }
            )}
          </p>
          <Button variant="outline" size="sm" onClick={retry}>
            <RefreshCw />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
        </div>
      </SettingsGroup>
    )
  }
  return (
    <>
      {target && support === 'supported' ? (
        <McpRepoServersSection repo={repo} target={target} />
      ) : (
        <McpConfigSection repo={repo} />
      )}
      <McpProjectEffectiveGroups project={project} />
    </>
  )
}
