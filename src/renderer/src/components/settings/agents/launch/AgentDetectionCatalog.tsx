import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { orderInstalledAgents } from '@/lib/agent-catalog/installed-agent-order'
import { mergeNewTabMenuOrder } from '../../../../../../shared/new-tab-menu/new-tab-menu-layout'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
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

const POINTER_OPTIONS = { activationConstraint: { distance: 5 } }
const KEYBOARD_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates }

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
  const saved = useAppStoreKey('settings', (settings) => settings?.installedAgentOrder)
  const [pending, setPending] = useState<string[] | null>(null)
  const order = pending ?? saved
  const installedAgents = orderInstalledAgents(detectedAgents, order, (agent) => agent.id)
  const ids: string[] = installedAgents.map((agent) => agent.id)
  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_OPTIONS)
  )
  const saveOrder = (next: string[]): void => {
    setPending(next)
    void appStoreActions.updateSettings({ installedAgentOrder: next }).finally(() => {
      setPending((current) => (current === next ? null : current))
    })
  }
  const sections = [
    { agents: installedAgents, installed: true },
    { agents: undetectedAgents, installed: false }
  ]
  const rows = sections.flatMap(({ agents, installed }) =>
    agents.map((agent) => ({ agent, installed, row: getRowProps(agent, installed) }))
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
      {detectedAgents.length === 0 && !detectionPending && !detectionFailed && (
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
        {sections.map(({ agents, installed }) => (
          <SettingsGroup
            key={installed ? 'installed' : 'available'}
            wrapAction={installed && Boolean(order?.length)}
            className={agents.length === 0 ? 'hidden' : undefined}
            title={
              installed ? (
                <span className="flex flex-wrap items-center gap-2">
                  {t('auto.components.settings.AgentsPane.02e0143be5', 'Installed')}
                  <SettingsBadge tone="accent">
                    {agents.length}{' '}
                    {t('auto.components.settings.AgentsPane.ed3e110e61', 'detected')}
                  </SettingsBadge>
                  {activeServerName ? (
                    <SettingsBadge tone="muted">
                      {t('auto.components.settings.AgentsPane.03e1a5081a', 'on {{value0}}', {
                        value0: activeServerName
                      })}
                    </SettingsBadge>
                  ) : null}
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  {t('auto.components.settings.AgentsPane.e8da2af684', 'Available to install')}
                  <SettingsBadge tone="muted">
                    {agents.length} {t('auto.components.settings.AgentsPane.024bd95089', 'agents')}
                  </SettingsBadge>
                </span>
              )
            }
            action={
              installed ? (
                <div className="flex flex-wrap items-center">
                  {order?.length ? (
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="xs"
                      className="h-7"
                      onClick={() => saveOrder([])}
                    >
                      {t('tabBar.createRow.reset', 'Reset Order')}
                    </Button>
                  ) : null}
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
                </div>
              ) : undefined
            }
          >
            <SettingsGroupScrollRows
              rowCount={agents.length}
              label={
                installed
                  ? t('auto.components.settings.AgentsPane.02e0143be5', 'Installed')
                  : t('auto.components.settings.AgentsPane.e8da2af684', 'Available to install')
              }
              rowsRef={installed ? installedBody : availableBody}
            />
          </SettingsGroup>
        ))}
        {/* A stable portal target preserves drafts and pending writes when a row changes cards. */}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) {
              return
            }
            const from = ids.indexOf(String(active.id))
            const to = ids.indexOf(String(over.id))
            if (from !== -1 && to !== -1) {
              saveOrder(mergeNewTabMenuOrder(arrayMove(ids, from, to), order))
            }
          }}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            {rows.map(({ agent, installed, row }) => (
              <AgentCatalogRowHost
                key={agent.id}
                registry={hosts}
                sortable={installed && ids.length > 1}
                row={{
                  ...row,
                  expanded: expandedByAgent[agent.id] ?? false,
                  onExpandedChange: (expanded) =>
                    setExpandedByAgent((previous) => ({
                      ...previous,
                      [agent.id]: expanded
                    }))
                }}
              />
            ))}
          </SortableContext>
        </DndContext>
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
