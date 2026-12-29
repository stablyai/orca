import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, ChevronDown, RefreshCw } from 'lucide-react'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { AgentCatalogRowProps } from './AgentCatalogRow'
import { agentCatalogRowInitiallyExpanded } from './agent-catalog-row-expansion'
import { AgentCatalogRowHost } from './AgentCatalogRowHost'
import type { AgentCatalogRowHost as RowHost } from './agent-catalog-row-placement'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { SettingsGroup, SettingsGroupScrollRows } from '../../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../../section-layout/settings-target-highlight'
import { AGENTS_INSTALLED_SECTION_ID } from '../agents-search'

function UndetectedAgentsDisclosure({
  count,
  open,
  onToggle,
  revealRef,
  rowsRef
}: {
  count: number
  open: boolean
  onToggle: () => void
  revealRef: React.Ref<HTMLDivElement>
  rowsRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div ref={revealRef}>
      <SettingsGroup>
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-h-11 w-full items-center justify-between gap-3 py-2.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          <span className="flex flex-wrap items-center gap-2">
            <span>{t('settings.agents.otherBuiltInClis', 'Other built-in CLIs not detected')}</span>
            <SettingsBadge tone="muted">
              {count} {t('auto.components.settings.AgentsPane.024bd95089', 'agents')}
            </SettingsBadge>
          </span>
          <ChevronDown
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-180'
            )}
          />
        </button>
        <div hidden={!open} className="border-t border-border">
          <SettingsGroupScrollRows
            rowCount={count}
            label={t('auto.components.settings.AgentsPane.e8da2af684', 'Available to install')}
            rowsRef={rowsRef}
          />
        </div>
      </SettingsGroup>
    </div>
  )
}

export function AgentDetectionCatalog({
  detectedAgents,
  undetectedAgents,
  detectionPending,
  detectionFailed,
  isRefreshing,
  activeServerEnvironmentId,
  activeServerName,
  onRefresh,
  getRowProps,
  getCopyRows,
  installedExtraCount = 0,
  installedAction,
  installedFooter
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
  /** The agent's copies, each a card of its own right after the agent's. */
  getCopyRows?: (agent: AgentCatalogEntry, isDetected: boolean) => AgentCatalogRowProps[]
  installedExtraCount?: number
  installedAction?: React.ReactNode
  installedFooter?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const installedBody = useRef<HTMLDivElement>(null)
  const availableBody = useRef<HTMLDivElement>(null)
  const [hosts] = useState(() => new Map<string, RowHost>())
  const [expandedByAgent, setExpandedByAgent] = useState<Partial<Record<string, boolean>>>({})
  const [undetectedPick, setUndetectedOpen] = useState<boolean | null>(null)
  const undetectedRevealRef = useSettingsTargetReveal<HTMLDivElement>(() => setUndetectedOpen(true))

  const sections = [
    { agents: detectedAgents, installed: true },
    { agents: undetectedAgents, installed: false }
  ].map(({ agents, installed }) => ({
    installed,
    rows: agents.flatMap((agent) =>
      [getRowProps(agent, installed), ...(getCopyRows?.(agent, installed) ?? [])].map((row) => ({
        key: row.rowId ?? row.agentId,
        row
      }))
    )
  }))
  const rows = sections.flatMap((section) => section.rows)
  // A copy is the user's own setup and may run its own command, so its card is not folded away.
  const undetectedOpen =
    undetectedPick ??
    sections.some(({ installed, rows }) => !installed && rows.some(({ row }) => row.copy))
  const arriving = rows.filter(({ key }) => !Object.hasOwn(expandedByAgent, key))
  // A deleted copy's state must not outlive its card: a new copy may be given the same id.
  const shown = new Set(rows.map(({ key }) => key))
  const gone = Object.keys(expandedByAgent).filter((key) => key.includes('.') && !shown.has(key))
  if (arriving.length > 0 || gone.length > 0) {
    setExpandedByAgent({
      ...Object.fromEntries(Object.entries(expandedByAgent).filter(([key]) => !gone.includes(key))),
      ...Object.fromEntries(
        arriving.map(({ key, row }) => [
          key,
          row.initiallyExpanded === true || agentCatalogRowInitiallyExpanded(row)
        ])
      )
    })
  }
  useLayoutEffect(() => {
    for (const { rows: sectionRows, installed } of sections) {
      const parent = (installed ? installedBody : availableBody).current
      if (!parent) {
        continue
      }
      let before: HTMLElement | null = null
      for (const { key } of sectionRows.toReversed()) {
        const host = hosts.get(key)
        if (!host) {
          continue
        }
        host.place(parent, before)
        before = host.element
      }
    }
  })

  const totalInstalled = detectedAgents.length + installedExtraCount
  const showInstalledCard = totalInstalled > 0 || Boolean(installedAction)

  return (
    <>
      {totalInstalled === 0 && !detectionPending && !detectionFailed && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border/50 px-3 py-3 text-sm text-muted-foreground">
          <span>
            {t(
              'auto.components.settings.AgentsPane.noAgentsDetected',
              'No agents detected. If one is installed, the probe may have timed out.'
            )}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <RefreshButton isRefreshing={isRefreshing} onRefresh={onRefresh} />
            {installedAction}
          </div>
        </div>
      )}

      <section
        data-agent-inventory-state={
          detectionFailed ? 'failed' : detectionPending ? 'pending' : 'ready'
        }
        id={AGENTS_INSTALLED_SECTION_ID}
        tabIndex={-1}
        className="space-y-4 scroll-mt-8 outline-none"
      >
        {showInstalledCard ? (
          <SettingsGroup
            className="has-[[data-settings-group-body]:empty]:hidden"
            title={
              <span className="flex flex-wrap items-center gap-2">
                {t('auto.components.settings.AgentsPane.02e0143be5', 'Installed')}
                <SettingsBadge tone="accent">
                  {totalInstalled}{' '}
                  {installedExtraCount > 0
                    ? t('settings.agents.readyCount', 'ready')
                    : t('auto.components.settings.AgentsPane.ed3e110e61', 'detected')}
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
            action={
              <div className="flex items-center gap-2">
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
                {installedAction}
              </div>
            }
          >
            <SettingsGroupScrollRows
              rowCount={detectedAgents.length}
              label={t('auto.components.settings.AgentsPane.02e0143be5', 'Installed')}
              rowsRef={installedBody}
            />
            {installedFooter}
          </SettingsGroup>
        ) : null}

        {undetectedAgents.length > 0 ? (
          <UndetectedAgentsDisclosure
            count={undetectedAgents.length}
            open={undetectedOpen}
            onToggle={() => setUndetectedOpen(!undetectedOpen)}
            revealRef={undetectedRevealRef}
            rowsRef={availableBody}
          />
        ) : null}
        {/* A stable portal target preserves drafts and pending writes when a row changes cards. */}
        {rows.map(({ key, row }) => (
          <AgentCatalogRowHost
            key={key}
            registry={hosts}
            row={{
              ...row,
              expanded: expandedByAgent[key] ?? false,
              onExpandedChange: (expanded) =>
                setExpandedByAgent((previous) => ({
                  ...previous,
                  [key]: expanded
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
