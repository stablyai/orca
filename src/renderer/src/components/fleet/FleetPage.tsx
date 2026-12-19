import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { RailPage, RailPageScroll } from '@/components/rail-page/RailPage'
import { RailPageHeader, RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { useRailPageEscape } from '@/components/rail-page/use-rail-page-escape'
import { fleetCoordinatorLabel } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { FLEET_SNAPSHOT_UNREADABLE } from './use-fleet-dashboard'
import { useFleetCoordinator } from './use-fleet-coordinator'
import {
  fleetTargetKey,
  useFleetCoordinators,
  type FleetCoordinatorRef
} from './fleet-coordinators'
import { FleetEventList } from './FleetEventList'
import { FleetCoordinatorDialogs } from './FleetCoordinatorDialogs'
import { FleetCoordinatorNode } from './FleetCoordinatorNode'
import { SettingsHostScopePicker } from '../settings/host-scope/SettingsHostScopePicker'
import { FleetPoolsTab } from './FleetPoolsTab'
import { FleetSectionError } from './FleetSectionError'
import { FleetHistoryProvider } from './FleetHistoryProvider'
import {
  FleetEditCoordinatorButton,
  FleetNewMenu,
  type FleetNewChoice
} from './coordinator-install/FleetNewMenu'
import { CreateCoordinatorDialog } from './coordinator-install/CreateCoordinatorDialog'
import { FleetPairHostDialog } from './coordinator-install/FleetPairHostDialog'
import { readK8sCoordinatorRecord } from './coordinator-install/k8s-coordinator-records'

type FleetTab = 'hosts' | 'pools' | 'events'

function isFleetTab(value: string): value is FleetTab {
  return value === 'hosts' || value === 'pools' || value === 'events'
}

/** One coordinator at a time, picked in the header like Settings picks its host: its tree of
 *  workers, pools and history, with the owner's actions. */
export default function FleetPage(): React.JSX.Element {
  const t = useTranslate()
  const closePage = appStoreActions.closeFleetPage
  useRailPageEscape(closePage)
  const view = useAppStoreFields(['fleetView'], (s) => s.fleetView)
  const opened = useMemo<FleetCoordinatorRef>(
    () => ({ key: fleetTargetKey(view.target), target: view.target, label: view.label }),
    [view.target, view.label]
  )
  const [selected, setSelected] = useState(opened)
  const [tab, setTab] = useState<FleetTab>('hosts')
  const [selectedOpen, setSelectedOpen] = useState(true)
  // Each open starts at the coordinator it named, open.
  useEffect(() => {
    setSelected(opened)
    setSelectedOpen(true)
    if (view.hostId) {
      setTab('hosts')
    }
  }, [opened, view.hostId, view.seq])
  const coordinators = useFleetCoordinators(opened)
  const environments = useAppStoreFields(['runtimeEnvironments'], (s) => s.runtimeEnvironments)
  const pickerEnvironments = useMemo(() => {
    const keys = new Set(coordinators.map((c) => c.key))
    return environments.filter((e) => keys.has(`env:${e.id}`))
  }, [coordinators, environments])
  const chooseHost = useCallback(
    (target: FleetCoordinatorRef['target']) => {
      const key = fleetTargetKey(target)
      const next = coordinators.find((c) => c.key === key)
      if (next) {
        setSelected(next)
        setSelectedOpen(true)
      }
    },
    [coordinators]
  )
  // The selected coordinator streams while its node is open or another tab shows it.
  const coordinator = useFleetCoordinator(selected, tab !== 'hosts' || selectedOpen)
  const { state } = coordinator
  const snapshot = state.snapshot
  const openDialog = coordinator.join?.dialogs.open ?? null
  const onOpened = selected.key === opened.key
  // A sidebar menu opened the page for one of its dialogs; each open asks once.
  useEffect(() => {
    if (!openDialog || !onOpened || view.intent === null) {
      return
    }
    setTab('pools')
    openDialog({ kind: view.intent === 'joinablePool' ? 'pool' : 'link' })
  }, [onOpened, openDialog, view.intent, view.seq])
  const [newDialog, setNewDialog] = useState<FleetNewChoice | null>(null)
  const selectedEnvironmentId =
    selected.target.kind === 'environment' ? selected.target.environmentId : null
  // Read on each render: a pairing in the dialog may have just saved it.
  const installed = selectedEnvironmentId ? readK8sCoordinatorRecord(selectedEnvironmentId) : null
  const showPools = useCallback((ref: FleetCoordinatorRef) => {
    setSelected(ref)
    setTab('pools')
  }, [])
  return (
    <RailPage as="main">
      <RailPageHeader
        title={t('fleet.page.title', 'Fleet')}
        scope={
          <SettingsHostScopePicker
            scope={{ target: selected.target, available: true }}
            environments={pickerEnvironments}
            showLocal={coordinators.some((c) => c.key === 'local')}
            onChoose={chooseHost}
          />
        }
        meta={
          snapshot ? fleetCoordinatorLabel(t, snapshot.coordinator, coordinator.nowMs) : undefined
        }
        close={{
          label: t('fleet.page.close', 'Close Fleet'),
          tooltip: t('fleet.page.close', 'Close Fleet'),
          onClose: closePage
        }}
        actions={
          <>
            {installed ? (
              <FleetEditCoordinatorButton onEdit={() => setNewDialog('editCoordinator')} />
            ) : null}
            <FleetNewMenu onChoose={setNewDialog} />
            <RailPageRefreshButton
              label={t('fleet.page.refresh', 'Ask hosts now')}
              busy={state.refreshing}
              onRefresh={() => void state.refresh()}
            />
          </>
        }
      />
      <RailPageScroll as="section" className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
        <div className="rail-page-row-gutter space-y-3 py-3">
          <FleetHistoryProvider
            coordinator={coordinator}
            enabled={tab !== 'events' && (tab !== 'hosts' || selectedOpen)}
          >
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(isFleetTab(value) ? value : 'hosts')}
            >
              <TabsList>
                <TabsTrigger value="hosts">
                  {t('fleet.tab.hosts', 'Hosts ({{n}})', { n: snapshot?.hosts.items.length ?? 0 })}
                </TabsTrigger>
                <TabsTrigger value="pools">
                  {t('fleet.tab.pools', 'Pools ({{n}})', {
                    n:
                      (snapshot?.pools.items.length ?? 0) +
                      (coordinator.join?.join.pools.items?.length ?? 0)
                  })}
                </TabsTrigger>
                <TabsTrigger value="events">{t('fleet.tab.events', 'Events')}</TabsTrigger>
              </TabsList>
              <TabsContent value="hosts">
                <div className="mt-3 space-y-3" data-fleet-coordinator-tree>
                  <FleetCoordinatorNode
                    coordinator={coordinator}
                    open={selectedOpen}
                    onToggle={() => setSelectedOpen((v) => !v)}
                    onShowPools={showPools}
                  />
                </div>
              </TabsContent>
              <TabsContent value="pools">
                <div className="mt-3 space-y-3">
                  <SelectedFleetState error={state.error} loading={snapshot === null} />
                  {snapshot ? (
                    <FleetPoolsTab
                      coordinator={coordinator}
                      snapshot={snapshot}
                      coordinators={coordinators}
                      onSelect={setSelected}
                    />
                  ) : null}
                </div>
              </TabsContent>
              <TabsContent value="events">
                <div className="mt-3 space-y-3">
                  <SelectedFleetState error={state.error} loading={snapshot === null} />
                  {snapshot ? (
                    <>
                      <FleetSectionError error={snapshot.events.error} />
                      <FleetEventList events={snapshot.events.items} />
                    </>
                  ) : null}
                </div>
              </TabsContent>
            </Tabs>
          </FleetHistoryProvider>
        </div>
      </RailPageScroll>
      <FleetCoordinatorDialogs coordinator={coordinator} />
      {newDialog === 'createCoordinator' ||
      (newDialog === 'editCoordinator' && installed && selectedEnvironmentId) ? (
        <CreateCoordinatorDialog
          image={coordinator.join?.join.image ?? null}
          editing={
            newDialog === 'editCoordinator' && installed && selectedEnvironmentId
              ? { environmentId: selectedEnvironmentId, form: installed }
              : undefined
          }
          onClose={() => setNewDialog(null)}
        />
      ) : null}
      {newDialog === 'pairHost' ? (
        <FleetPairHostDialog onPaired={() => undefined} onClose={() => setNewDialog(null)} />
      ) : null}
    </RailPage>
  )
}

function SelectedFleetState({
  error,
  loading
}: {
  error: string | null
  loading: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error === FLEET_SNAPSHOT_UNREADABLE
          ? t(
              'fleet.page.unreadable',
              'The coordinator answered in a form this Orca cannot read. Update Orca on both sides.'
            )
          : t('fleet.page.error', 'The coordinator did not answer: {{reason}}', { reason: error })}
      </p>
    )
  }
  return loading ? (
    <p className="text-sm text-muted-foreground">{t('fleet.page.loading', 'Reading the fleet…')}</p>
  ) : null
}
