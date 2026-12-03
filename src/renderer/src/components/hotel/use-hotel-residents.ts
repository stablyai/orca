// The live Hotel: residents from the dashboard's global inventory, kept honest across host outages,
// seated at desks that survive arrivals, departures and reopening.
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { useBots } from '@/lib/bot-catalog'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useTranslate } from '@/i18n/use-translate'
import {
  useAppStoreWithHostStatuses,
  useRuntimeStatusByEnvironmentId
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { agentChildRowName } from '@/components/agent/status/agent-child-row-text'
import { useLiveDashboardSnapshot } from '../dashboard/snapshot/useLiveDashboardSnapshot'
import { collectActiveDashboardWorkspaces } from '../dashboard/snapshot/dashboard-snapshot-workspaces'
import { isConnectedRuntimeHostState } from '../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { tabHasLivePty } from '../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { hotelHostContactId } from './model/hotel-host-return'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { buildHotelResidents, type HotelResident } from './model/hotel-residents'
import {
  buildHotelSources,
  hotelHosts,
  isHotelHostAvailable,
  type HotelHostInfo
} from './model/hotel-inventory'
import {
  attributeHotelBot,
  hotelBotHomeOf,
  type HotelBotSubject
} from './model/hotel-bot-attribution'
import {
  retainUnavailableHostResidents,
  type HotelHostSnapshot
} from './model/hotel-host-retention'
import { assignHotelSeats } from './model/hotel-seating'
import { useHotelHostReconfirmation } from './use-hotel-host-reconfirmation'
import type { HotelSeatingState } from '../../../../shared/hotel/hotel-seating-state'

/** Freshness decays without new events; re-derive at this cadence while the window is visible so
 *  silence turns into unknown (and at once when it is shown again). */
const FRESHNESS_TICK_MS = 15_000

// Last reliable residents per host, shared by every Hotel in this window and kept for the window's
// life, so a host lost while no Hotel is showing still shows who was last seen there. Written only
// from effects, after a render has observed the hosts.
let hostSnapshots: ReadonlyMap<string, HotelHostSnapshot> = new Map()

export function hotelZoneKey(resident: Pick<HotelResident, 'hostId' | 'projectId'>): string {
  return `${resident.hostId}|${resident.projectId}`
}

export type HotelPopulation = {
  residents: HotelResident[]
  hosts: Map<string, HotelHostInfo>
  seating: HotelSeatingState
  zoneNames: Map<string, string>
  /** Residents put to sleep, hidden from the office by default. */
  asleep: number
}

/** `active`: the Hotel is showing in a visible window; paired hosts are re-asked only then. */
export function useHotelPopulation(active: boolean): HotelPopulation {
  const t = useTranslate()
  const botHomesLabel = t('hotel.zone.botHomes', 'Bots')
  const snapshot = useLiveDashboardSnapshot()
  const statuses = useRuntimeStatusByEnvironmentId()
  // Only which tabs have a live terminal matters here; terminal churn elsewhere re-renders nothing.
  const liveTabIds = useAppStore(
    useShallow((s) =>
      Object.keys(s.ptyIdsByTabId).filter((tabId) => tabHasLivePty(s.ptyIdsByTabId, tabId))
    )
  )
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const removedRuntimeEnvironmentIds = useAppStore((s) => s.removedRuntimeEnvironmentIds)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const sshConnectionStates = useAppStore((s) => s.sshConnectionStates)
  const settings = useAppStore((s) => s.settings)
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const projectGroups = useAppStore((s) => s.projectGroups)
  const folderAncestors = useAppStoreWithHostStatuses((s, hostStatuses) =>
    selectFolderAncestorsByIdentity(s, hostStatuses)
  )
  const bots = useBots()
  const chatSleptAt = useAppStore((s) => s.structuredChatSleptAtByPaneKey)
  const storedSeating = useAppStore((s) => s.hotelSeating)
  const setHotelSeating = useAppStore((s) => s.setHotelSeating)
  const [now, setNow] = useState(() => Date.now())
  useEffect(
    () =>
      installWindowVisibilityInterval({
        run: () => setNow(Date.now()),
        intervalMs: FRESHNESS_TICK_MS
      }),
    []
  )

  const hosts = useMemo(() => {
    const removed = new Set(removedRuntimeEnvironmentIds ?? [])
    return hotelHosts({
      runtimeEnvironments: (runtimeEnvironments ?? []).filter((env) => !removed.has(env.id)),
      isRuntimeConnected: (environmentId) =>
        isConnectedRuntimeHostState(
          runtimeHostConnectionStateForEntry(statuses.get(environmentId))
        ),
      sshTargets: sshTargetLabels ?? new Map(),
      isSshConnected: (targetId) => sshConnectionStates.get(targetId)?.status === 'connected',
      hostLabels: getHostDisplayLabelOverrides(settings),
      localLabel: t('hotel.host.local', 'This computer')
    })
  }, [
    runtimeEnvironments,
    removedRuntimeEnvironmentIds,
    statuses,
    sshTargetLabels,
    sshConnectionStates,
    settings,
    t
  ])

  // Workspace records by the host-scoped id cards carry, to find each one's bot.
  const workspaceRecords = useMemo(() => {
    const records = new Map<string, ReturnType<typeof collectActiveDashboardWorkspaces>[number]>()
    for (const workspace of collectActiveDashboardWorkspaces(
      { repos, worktreesByRepo, folderWorkspaces, projectGroups },
      false
    )) {
      const hostId = getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined)
      records.set(`${hostId}|${workspace.worktree.id}`, workspace)
    }
    return records
  }, [repos, worktreesByRepo, folderWorkspaces, projectGroups])

  // Folder workspaces by the host-scoped id cards carry.
  const folderByWorkspace = useMemo(() => {
    const folders = new Map<string, NonNullable<typeof folderWorkspaces>[number]>()
    for (const folder of folderWorkspaces ?? []) {
      folders.set(`${getRepoExecutionHostId(folder)}|${folderWorkspaceKey(folder.id)}`, folder)
    }
    return folders
  }, [folderWorkspaces])

  // The contact this window has with each answering paired host: new contact (a restart or a
  // reconnect) means agents there may have ended unseen.
  const contactIds = useMemo(() => {
    const contacts = new Map<string, string>()
    for (const host of hosts.values()) {
      const parsed = parseExecutionHostId(host.id)
      const entry =
        host.available && parsed?.kind === 'runtime'
          ? statuses.get(parsed.environmentId)
          : undefined
      const runtimeId = lastVerifiedRuntimeStatus(entry)?.runtimeId
      if (entry && runtimeId) {
        contacts.set(host.id, hotelHostContactId({ ...entry, runtimeId }))
      }
    }
    return contacts
  }, [hosts, statuses])

  const sources = useMemo(() => {
    const botFor = (subject: HotelBotSubject) => {
      const workspace = workspaceRecords.get(`${subject.hostId}|${subject.worktreeId}`)
      return attributeHotelBot({
        subject,
        bots,
        folder: folderByWorkspace.get(`${subject.hostId}|${subject.worktreeId}`),
        ancestors: workspace
          ? (folderAncestors.get(getWorktreeHostIdentity(workspace.worktree)) ?? [])
          : []
      })
    }
    return buildHotelSources({
      cards: snapshot.cards,
      rowsForWorktree: (worktreeId) =>
        useAppStore.getState().agentStatusByPaneKey.projection.list(worktreeId),
      liveTabIds: new Set(liveTabIds),
      isHostAvailable: (hostId) => isHotelHostAvailable(hosts, hostId),
      botFor,
      botHomeOf: ({ hostId, worktreeId }) =>
        hotelBotHomeOf({ hostId, bots, folder: folderByWorkspace.get(`${hostId}|${worktreeId}`) }),
      botHomes: botHomesLabel,
      isChatAsleep: (paneKey) => typeof chatSleptAt[paneKey] === 'number',
      childName: agentChildRowName
    })
  }, [
    snapshot,
    liveTabIds,
    hosts,
    bots,
    workspaceRecords,
    folderByWorkspace,
    folderAncestors,
    botHomesLabel,
    chatSleptAt
  ])
  // Sleeping workspaces are hidden by default: asleep sessions are counted, never seated.
  const awake = useMemo(() => sources.filter((source) => !source.asleep), [sources])
  const asleep = useMemo(
    () =>
      buildHotelResidents(
        sources.filter((source) => source.asleep),
        now
      ).length,
    [sources, now]
  )
  const confirmed = useHotelHostReconfirmation(awake, contactIds, now, active)
  const live = useMemo(() => buildHotelResidents(confirmed, now), [confirmed, now])

  const retention = useMemo(() => {
    const availability = new Map([...hosts.values()].map((host) => [host.id, host.available]))
    return retainUnavailableHostResidents({
      current: live,
      snapshots: hostSnapshots,
      hosts: availability,
      now
    })
  }, [live, hosts, now])
  useEffect(() => {
    hostSnapshots = retention.snapshots
  }, [retention])
  const retained = retention.residents

  // Desks live in this device's persisted UI state: every Hotel tab and window reads the same seating,
  // and the stored copy changes only when someone sits, leaves or is forgotten.
  const seating = useMemo(
    () =>
      assignHotelSeats(
        storedSeating,
        retained.map((resident) => ({
          key: resident.key,
          zone: hotelZoneKey(resident),
          cluster: `${resident.hostId}|${resident.worktreeId}`,
          ...(resident.parentKey ? { parentKey: resident.parentKey } : {})
        })),
        now
      ),
    [storedSeating, retained, now]
  )
  useEffect(() => {
    if (seating !== storedSeating) {
      setHotelSeating(seating)
    }
  }, [seating, storedSeating, setHotelSeating])

  const zoneNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const resident of retained) {
      const host = hosts.get(resident.hostId)
      const remote = resident.hostId !== 'local' && host
      names.set(
        hotelZoneKey(resident),
        remote ? `${resident.projectName} · ${host.label}` : resident.projectName
      )
    }
    return names
  }, [retained, hosts])

  return { residents: retained, hosts, seating, zoneNames, asleep }
}
