import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import type {
  PtyManagementOlderHost,
  PtyManagementSession
} from '../../../../../../preload/api/terminal/pty-management-api'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { getManageSessionsSearchEntries } from './manage-sessions-search'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { useDaemonActions, DaemonActionDialog } from '../../../shared/useDaemonActions'
import { ManageSessionKillDialog, type PendingSessionKill } from './ManageSessionKillDialog'
import { killConfirmedSessions } from './kill-confirmed-sessions'
import { ManageSessionsTable } from './ManageSessionsTable'
import {
  notifyDaemonSessionInventoryInvalidated,
  subscribeDaemonSessionInventoryInvalidated
} from '../../../shared/daemon-session-inventory-invalidation'
import { MANAGE_SESSIONS_SECTION_ID } from './open-terminal-manage-sessions'
import { TerminalTccAttributionNotice } from '../../developer-permissions/TerminalTccAttributionNotice'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function ManageSessionsSection(): React.JSX.Element {
  const t = useTranslate()
  const [sessions, setSessions] = useState<PtyManagementSession[]>([])
  const [olderHosts, setOlderHosts] = useState<PtyManagementOlderHost[]>([])
  const [degraded, setDegraded] = useState(false)
  const [listingIncomplete, setListingIncomplete] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(true)
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  const [pendingKill, setPendingKill] = useState<PendingSessionKill | null>(null)
  const [isKilling, setIsKilling] = useState(false)
  const [attributionRefreshRevision, setAttributionRefreshRevision] = useState(0)
  const optimisticRollback = useRef<{
    sessions: PtyManagementSession[]
    listingIncomplete: boolean
  } | null>(null)
  const isMounted = useRef(true)
  const refreshSequence = useRef(0)
  const mutationInFlight = useRef(false)
  const notifyingOwnInvalidation = useRef(false)

  const tabsByWorktree = useAppStoreKey('tabsByWorktree')
  const ptyIdsByTabId = useAppStoreKey('ptyIdsByTabId')
  const setActiveView = appStoreActions.setActiveView
  const closeSettingsPage = appStoreActions.closeSettingsPage

  const ptyIdToTabId = useMemo(() => {
    const map = new Map<string, string>()
    for (const [tabId, ptyIds] of Object.entries(ptyIdsByTabId)) {
      for (const ptyId of ptyIds) {
        map.set(ptyId, tabId)
      }
    }
    return map
  }, [ptyIdsByTabId])

  const tabIdToWorktreeId = useMemo(() => {
    const map = new Map<string, string>()
    for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
      for (const tab of tabs) {
        map.set(tab.id, worktreeId)
      }
    }
    return map
  }, [tabsByWorktree])

  const handleNavigate = useCallback(
    (tabId: string) => {
      const worktreeId = tabIdToWorktreeId.get(tabId)
      if (worktreeId) {
        activateAndRevealWorktree(worktreeId)
      }
      setActiveView('terminal')
      activateTabAndFocusPane(tabId, null)
      closeSettingsPage()
    },
    [tabIdToWorktreeId, setActiveView, closeSettingsPage]
  )

  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
    }
  }, [])

  const refresh = useCallback(async (): Promise<PtyManagementSession[]> => {
    // A reply captured before a kill can arrive after its follow-up refresh.
    const sequence = ++refreshSequence.current
    const isLatest = () => isMounted.current && sequence === refreshSequence.current
    setIsRefreshing(true)
    try {
      const result = await window.api.pty.management.listSessions()
      if (!isLatest() || mutationInFlight.current) {
        return result.sessions
      }
      setSessions(result.sessions)
      setOlderHosts(result.olderHosts)
      setDegraded(result.degraded)
      setListingIncomplete(result.listingIncomplete === true)
      return result.sessions
    } catch (err) {
      if (isLatest() && !mutationInFlight.current) {
        console.error('[manage-sessions] listSessions failed', err)
        setListingIncomplete(true)
        toast.error(
          translate(
            'auto.components.settings.ManageSessionsSection.c535cbdd09',
            'Couldn’t load sessions.'
          ),
          {
            description: readIpcErrorDetail(err)
          }
        )
      }
      return []
    } finally {
      if (isLatest()) {
        setIsRefreshing(false)
        setHasLoadedOnce(true)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Retained search sections need invalidation from external kills; own mutations refresh when settled.
  useEffect(
    () =>
      subscribeDaemonSessionInventoryInvalidated(() => {
        if (notifyingOwnInvalidation.current || mutationInFlight.current) {
          return
        }
        void refresh()
      }),
    [refresh]
  )

  const notifyForeignSurfaces = useCallback((): void => {
    notifyingOwnInvalidation.current = true
    try {
      notifyDaemonSessionInventoryInvalidated()
    } finally {
      notifyingOwnInvalidation.current = false
    }
  }, [])

  const sessionCount = sessions.length

  const daemonActions = useDaemonActions({
    onKillAllStart: () => {
      mutationInFlight.current = true
      optimisticRollback.current = { sessions, listingIncomplete }
      setSessions([])
      setListingIncomplete(false)
    },
    onKillAllError: () => {
      if (isMounted.current && optimisticRollback.current) {
        setSessions(optimisticRollback.current.sessions)
        setListingIncomplete(optimisticRollback.current.listingIncomplete)
      }
    },
    onKillAllSettled: () => {
      optimisticRollback.current = null
      mutationInFlight.current = false
      void refresh()
    },
    onRestartSettled: () => {
      notifyForeignSurfaces()
      setAttributionRefreshRevision((revision) => revision + 1)
      void refresh()
    }
  })

  const runConfirmed = useCallback(
    async (confirmed: PendingSessionKill) => {
      setIsKilling(true)
      mutationInFlight.current = true
      try {
        await killConfirmedSessions(confirmed)
        mutationInFlight.current = false
        notifyForeignSurfaces()
        await refresh()
      } catch (err) {
        toast.error(
          confirmed.scope === 'olderHosts'
            ? translate(
                'settings.terminal.manageSessions.olderHostsStopFailed',
                'Couldn’t stop sessions on older hosts.'
              )
            : translate(
                'auto.components.settings.ManageSessionsSection.8dbd96b463',
                'Couldn’t kill session.'
              ),
          {
            description: readIpcErrorDetail(err)
          }
        )
        void refresh()
      } finally {
        mutationInFlight.current = false
        if (isMounted.current) {
          setIsKilling(false)
          setPendingKill(null)
        }
      }
    },
    [notifyForeignSurfaces, refresh]
  )

  const isBusy = isKilling || daemonActions.isBusy

  return (
    <SettingsGroup
      title={t('auto.components.settings.ManageSessionsSection.0e07cc838b', 'Manage sessions')}
      description={t(
        'auto.components.settings.ManageSessionsSection.7c4889a724',
        'Stop sessions or restart the daemon to recover frozen terminals.'
      )}
    >
      <SearchableSetting
        title={getManageSessionsSearchEntries()[0].title}
        description={getManageSessionsSearchEntries()[0].description}
        keywords={getManageSessionsSearchEntries()[0].keywords}
        className="space-y-3 py-3"
        id={MANAGE_SESSIONS_SECTION_ID}
      >
        <TerminalTccAttributionNotice
          showManageSessionsButton={false}
          refreshRevision={attributionRefreshRevision}
        />
        {degraded ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-settings-detail text-status-warning-foreground"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t(
              'settings.terminal.manageSessions.degraded',
              'New local shells will end when you quit Orca. Restart the daemon to restore persistent terminals.'
            )}
          </div>
        ) : null}
        <ManageSessionsTable
          degraded={degraded}
          sessions={sessions}
          olderHosts={olderHosts}
          hasLoadedOnce={hasLoadedOnce}
          listingIncomplete={listingIncomplete}
          sessionCount={sessionCount}
          isBusy={isBusy}
          isRefreshing={isRefreshing}
          daemonBusyKind={daemonActions.busyKind}
          ptyIdToTabId={ptyIdToTabId}
          onRefresh={() => void refresh()}
          onKillAll={() => daemonActions.setPending('killAll')}
          onRestartDaemon={() => daemonActions.setPending('restart')}
          onNavigate={handleNavigate}
          onRequestKill={setPendingKill}
        />
      </SearchableSetting>

      <ManageSessionKillDialog
        pending={pendingKill}
        isBusy={isBusy}
        onCancel={() => setPendingKill(null)}
        onConfirm={(confirmed) => void runConfirmed(confirmed)}
      />
      <DaemonActionDialog api={daemonActions} />
    </SettingsGroup>
  )
}
