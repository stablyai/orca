import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { AgentCatalogRowProps } from './AgentCatalogRow'
import { agentCatalogRowInitiallyExpanded } from './agent-catalog-row-expansion'
import { AgentCatalogRowHost } from './AgentCatalogRowHost'
import type { AgentCatalogRowHost as RowHost } from './agent-catalog-row-placement'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { SettingsGroup, SettingsGroupScrollRows } from '../../section-layout/SettingsGroup'
import { AGENTS_INSTALLED_SECTION_ID } from '../agents-search'

export function AgentDetectionCatalog({
  detectedAgents,
  undetectedAgents,
  detectionPending,
  detectionFailed,
  isRefreshing,
  activeServerEnvironmentId,
  activeServerName,
  onRefresh,
  getRowProps
}: {
  detectedAgents: AgentCatalogEntry[]
  undetectedAgents: AgentCatalogEntry[]
  detectionPending: boolean
  detectionFailed: boolean
  isRefreshing: boolean
  activeServerEnvironmentId: string | null
  activeServerName: string | null
  onRefresh: () => void
  getRowProps: (agent: AgentCatalogEntry, isDetected: boolean) => AgentCatalogRowProps
}): React.JSX.Element {
  const t = useTranslate()
  const installedBody = useRef<HTMLDivElement>(null)
  const availableBody = useRef<HTMLDivElement>(null)
  const [hosts] = useState(() => new Map<TuiAgent, RowHost>())
  const [expandedByAgent, setExpandedByAgent] = useState<Partial<Record<TuiAgent, boolean>>>({})
  const detectionReady = !detectionPending && !detectionFailed
  const installedTitle = t('auto.components.settings.AgentsPane.02e0143be5', 'Installed')
  const undetectedTitle = detectionReady
    ? t('settings.agents.cliNotDetected', 'CLI not detected')
    : t('auto.components.settings.agents.search.bb9ad95777', 'Agents')
  const sections = [
    { agents: detectedAgents, installed: true, title: installedTitle },
    { agents: undetectedAgents, installed: false, title: undetectedTitle }
  ]
  const rows = sections.flatMap(({ agents, installed }) =>
    agents.map((agent) => ({ agent, row: getRowProps(agent, installed) }))
  )
  const arriving = rows.filter(({ agent }) => !Object.hasOwn(expandedByAgent, agent.id))
  if (arriving.length > 0) {
    setExpandedByAgent({
      ...expandedByAgent,
      ...Object.fromEntries(
        arriving.map(({ agent, row }) => [agent.id, agentCatalogRowInitiallyExpanded(row)])
      )
    })
  }
  useLayoutEffect(() => {
    for (const { agents, installed } of sections) {
      const parent = (installed ? installedBody : availableBody).current
      if (!parent) {
        continue
      }
      let before: HTMLElement | null = null
      for (const agent of agents.toReversed()) {
        const host = hosts.get(agent.id)
        if (!host) {
          continue
        }
        host.place(parent, before)
        before = host.element
      }
    }
  })
  return (
    <>
      {detectedAgents.length === 0 && detectionReady && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border/50 px-3 py-3 text-sm text-muted-foreground">
          <span>
            {t(
              'auto.components.settings.AgentsPane.noAgentsDetected',
              'No agents detected. If one is installed, the probe may have timed out.'
            )}
          </span>
          <RefreshButton isRefreshing={isRefreshing} onRefresh={onRefresh} />
        </div>
      )}

      <section
        data-agent-inventory-state={
          detectionFailed ? 'failed' : detectionPending ? 'pending' : 'ready'
        }
        id={AGENTS_INSTALLED_SECTION_ID}
        tabIndex={-1}
        className="space-y-10 scroll-mt-8 outline-none"
      >
        {sections.map(({ agents, installed, title }) => (
          <SettingsGroup
            key={installed ? 'installed' : 'available'}
            className={agents.length === 0 ? 'hidden' : undefined}
            title={
              <span
                className={cn(
                  'flex flex-wrap items-center gap-2',
                  !installed && 'text-muted-foreground'
                )}
              >
                {title}
                <SettingsBadge tone={installed ? 'accent' : 'muted'}>
                  {installed ? (
                    <>
                      {agents.length}{' '}
                      {t('auto.components.settings.AgentsPane.ed3e110e61', 'detected')}
                    </>
                  ) : (
                    t('sidebar.agentSummary.agentCount', '{{count}} agents', {
                      count: agents.length,
                      defaultValue_one: '{{count}} agent'
                    })
                  )}
                </SettingsBadge>
                {activeServerName ? (
                  <SettingsBadge tone="muted">
                    {t('auto.components.settings.AgentsPane.03e1a5081a', 'on {{value0}}', {
                      value0: activeServerName
                    })}
                  </SettingsBadge>
                ) : null}
              </span>
            }
            description={
              !installed && detectionReady
                ? t(
                    'settings.agents.cliSetupHint',
                    'Desktop apps may not include the command-line tool (CLI). Install the CLI on this host, then refresh. If it’s already installed, expand the row to enter its full path.'
                  )
                : undefined
            }
            action={
              installed ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onRefresh}
                  disabled={isRefreshing}
                  title={
                    activeServerEnvironmentId
                      ? t(
                          'auto.components.settings.AgentsPane.25a41a9aad',
                          'Re-detect agents installed on this server'
                        )
                      : t(
                          'auto.components.settings.AgentsPane.13647f9f80',
                          'Re-read your shell PATH and re-detect installed agents'
                        )
                  }
                  className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={cn('size-3', isRefreshing && 'animate-spin')} />
                  {isRefreshing
                    ? t('auto.components.settings.AgentsPane.c9b33eb5c0', 'Refreshing…')
                    : t('auto.components.settings.AgentsPane.0d9e293a02', 'Refresh')}
                </Button>
              ) : undefined
            }
          >
            <SettingsGroupScrollRows
              rowCount={agents.length}
              label={title}
              rowsRef={installed ? installedBody : availableBody}
            />
          </SettingsGroup>
        ))}
        {/* A stable portal target preserves drafts and pending writes when a row changes cards. */}
        {rows.map(({ agent, row }) => (
          <AgentCatalogRowHost
            key={agent.id}
            registry={hosts}
            row={{
              ...row,
              cliSetupGuide:
                detectionReady && !row.isDetected && agent.cliInstallUrl ? (
                  <CliSetupGuide label={row.label} url={agent.cliInstallUrl} />
                ) : undefined,
              expanded: expandedByAgent[agent.id] ?? false,
              onExpandedChange: (expanded) =>
                setExpandedByAgent((previous) => ({
                  ...previous,
                  [agent.id]: expanded
                }))
            }}
          />
        ))}
      </section>

      {detectionPending && !detectionFailed && (
        <div className="flex items-center justify-center rounded-md border border-dashed border-border/50 py-6 text-sm text-muted-foreground">
          {t('auto.components.settings.AgentsPane.d83834f5e6', 'Detecting installed agents…')}
        </div>
      )}

      {detectionFailed && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            {t(
              'auto.components.settings.AgentsPane.remoteDetectionFailed',
              'Couldn’t detect installed agents. Check the host connection and try again.'
            )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onRefresh}
            className="h-6 shrink-0 gap-1.5 px-2 text-destructive hover:text-destructive"
          >
            <RefreshCw className="size-3" />
            {t('auto.components.settings.AgentsPane.retryDetection', 'Retry')}
          </Button>
        </div>
      )}
    </>
  )
}

function CliSetupGuide({ label, url }: { label: string; url: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button asChild variant="ghost-inset" size="xs" className="-my-1.5 min-w-0 shrink">
      <a href={url} target="_blank" rel="noopener noreferrer" onClick={openAppHttpLinkFromAnchor}>
        <span className="sr-only">{label} </span>
        <span className="truncate">{t('settings.agents.cliSetupGuide', 'CLI setup guide')}</span>
        <ExternalLink className="size-3" />
      </a>
    </Button>
  )
}

function RefreshButton({
  isRefreshing,
  onRefresh
}: {
  isRefreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={onRefresh}
      disabled={isRefreshing}
      className="h-7 shrink-0 gap-1.5 text-xs"
    >
      <RefreshCw className={cn('size-3', isRefreshing && 'animate-spin')} />
      {isRefreshing
        ? t('auto.components.settings.AgentsPane.c9b33eb5c0', 'Refreshing…')
        : t('auto.components.settings.AgentsPane.0d9e293a02', 'Refresh')}
    </Button>
  )
}
