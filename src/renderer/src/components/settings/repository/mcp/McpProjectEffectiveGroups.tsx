// Project › MCP servers, the rest of the effective set beside the host's switches: what the project's own
// config sets (`config.mcpServers`, no editor yet) and, for a project on Orca Cloud, the Orca Cloud servers
// its cloud runs get. Each row carries its scope (.context/cloud/specs/settings-scopes.md).
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BotToolLogo } from '@/components/bots/apps/BotToolAppRow'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Project, ProjectMcpServerEntry } from '../../../../../../shared/project/project-types'
import { orcaCloudProjectIdOf } from '../../../../../../shared/project/cloud/project-cloud-link'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsScopePill, type SettingsItemScope } from '../../host-scope/settings-scope-pill'
import { cloudScopeOwner } from '../../orca-cloud/mcp/OrcaCloudMcpServerList'
import { useOrcaCloudMcp } from '../../orca-cloud/mcp/use-orca-cloud-mcp'
import { MCP_SERVERS_ORCA_CLOUD_ANCHOR } from '../../orca-cloud/orca-cloud-settings-anchors'

function ScopedRow({
  name,
  detail,
  line,
  scope
}: {
  name: string
  detail?: string
  line: string
  scope: SettingsItemScope
}): React.JSX.Element {
  return (
    <div data-settings-row="" className="flex min-h-[42px] items-center gap-3">
      <BotToolLogo name={name} detail={detail} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm leading-5 font-medium" title={name}>
            {name}
          </span>
          <SettingsScopePill scope={scope} />
        </span>
        <span className="block truncate text-xs leading-4 text-muted-foreground" title={line}>
          {line}
        </span>
      </span>
    </div>
  )
}

/** One override in the project's config, in words. */
export function projectMcpEntryLine(entry: ProjectMcpServerEntry, t: Translate): string {
  if (entry === false || (typeof entry === 'object' && entry.enabled === false)) {
    return t('settings.mcpServers.project.off', 'Off in this project')
  }
  if (entry === true) {
    return t('settings.mcpServers.project.on', 'On in this project')
  }
  const address = entry.url ?? [entry.command, ...(entry.args ?? [])].filter(Boolean).join(' ')
  const needs = entry.envVarNames?.length
    ? t('settings.mcpServers.project.needs', 'Needs {{names}}', {
        names: entry.envVarNames.join(', ')
      })
    : null
  return [address || t('settings.mcpServers.project.on', 'On in this project'), needs]
    .filter(Boolean)
    .join(' · ')
}

function ProjectConfigGroup({ project }: { project: Project }): React.JSX.Element | null {
  const t = useTranslate()
  const entries = Object.entries(project.config?.mcpServers ?? {})
  if (entries.length === 0) {
    return null
  }
  return (
    <SettingsGroup
      title={t('settings.mcpServers.project.title', 'Set in the project')}
      description={t(
        'settings.mcpServers.project.description',
        'The project’s own settings. Where they name a server, they win over the switches above in its cloud workspaces.'
      )}
    >
      {entries.map(([name, entry]) => (
        <ScopedRow
          key={name}
          name={name}
          detail={typeof entry === 'object' ? entry.url : undefined}
          line={projectMcpEntryLine(entry, t)}
          scope={{ kind: 'project' }}
        />
      ))}
    </SettingsGroup>
  )
}

function OrcaCloudGroup({ cloudProjectId }: { cloudProjectId: string }): React.JSX.Element | null {
  const t = useTranslate()
  const cloud = useOrcaCloudMcp()
  if (cloud.current.state !== 'ready') {
    return null
  }
  // A Cloud run gets the servers for all projects and the ones for this project.
  const servers = cloud.current.list.servers.filter(
    (server) => server.projectId === null || server.projectId === cloudProjectId
  )
  const manage = (): void => {
    const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
    openSettingsTarget({
      pane: 'mcp-servers',
      repoId: null,
      sectionId: MCP_SERVERS_ORCA_CLOUD_ANCHOR
    })
    openSettingsPage()
  }
  return (
    <SettingsGroup
      title={t('settings.mcpServers.project.cloudTitle', 'On Orca Cloud')}
      description={t(
        'settings.mcpServers.project.cloudDescription',
        'This project’s cloud workspaces, routines and bots get these too.'
      )}
      action={
        <Button variant="ghost" size="xs" onClick={manage}>
          <ExternalLink className="size-3.5" />
          {t('settings.mcpServers.project.cloudManage', 'Manage')}
        </Button>
      }
    >
      {servers.length === 0 ? (
        <p data-settings-row="" className="py-3 text-sm text-muted-foreground">
          {t('settings.mcpServers.project.cloudEmpty', 'No Orca Cloud servers for this project.')}
        </p>
      ) : null}
      {servers.map((server) => (
        <ScopedRow
          key={server.id}
          name={server.name}
          detail={server.url ?? undefined}
          line={
            server.projectId
              ? t('settings.mcpServers.project.cloudThisProject', 'This project only')
              : t('settings.orcaCloud.mcpServers.allProjects', 'All projects')
          }
          scope={{ kind: 'cloud', owner: cloudScopeOwner(server) }}
        />
      ))}
    </SettingsGroup>
  )
}

export function McpProjectEffectiveGroups({
  project
}: {
  project: Project | null
}): React.JSX.Element | null {
  const cloudAvailable = useOrcaCloudApiAvailable()
  const connected = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'connected')
  if (!project) {
    return null
  }
  const cloudProjectId = cloudAvailable && connected ? orcaCloudProjectIdOf(project) : null
  return (
    <>
      <ProjectConfigGroup project={project} />
      {cloudProjectId ? <OrcaCloudGroup cloudProjectId={cloudProjectId} /> : null}
    </>
  )
}
