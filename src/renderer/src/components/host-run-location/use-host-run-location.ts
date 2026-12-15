import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { fleetOffer } from '../fleet/fleet-coordinators'
import { useFleetHostRegistry, type FleetRegistryHit } from '../fleet/fleet-host-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  executionHostIdOfPtyId,
  resolveHostRunLocation,
  type HostRunLocation
} from '../../../../shared/execution-host/host-run-location'
import { isEphemeralVmRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'

/** The host one tab runs on: its own recorded host, then its terminal's PTY, then its workspace's. */
export function selectTabExecutionHostId(
  state: AppState,
  worktreeId: string,
  tab: { executionHostId?: ExecutionHostId; terminalTabId?: string | null }
): ExecutionHostId {
  if (tab.executionHostId) {
    return tab.executionHostId
  }
  for (const ptyId of tab.terminalTabId ? (state.ptyIdsByTabId[tab.terminalTabId] ?? []) : []) {
    const fromPty = executionHostIdOfPtyId(ptyId)
    if (fromPty) {
      return fromPty
    }
  }
  return getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? LOCAL_EXECUTION_HOST_ID
}

/** Chips show only while a fleet switch is on: without a fleet there is nothing to tell apart. */
export function useFleetSwitchOn(): boolean {
  return useAppStoreFields(
    ['settings'],
    (s) =>
      s.settings?.experimentalFleetDashboard === true ||
      s.settings?.experimentalWorkerFleet === true
  )
}

type HostStatusFacts = { coordinator: boolean; installationId: string | null }

function statusFacts(entry: RuntimeEnvironmentStatus | undefined): HostStatusFacts {
  const status = isRuntimeHostContactRevoked(entry) ? null : lastVerifiedRuntimeStatus(entry)
  return {
    coordinator: fleetOffer(entry) !== 'none',
    installationId: status?.hostDescriptor?.installationId ?? null
  }
}

const NO_FACTS: HostStatusFacts = { coordinator: false, installationId: null }
const factsByStatus = new WeakMap<RuntimeEnvironmentStatus, HostStatusFacts>()

/** One object per status entry, so the status subscription only wakes on a real change. */
function selectStatusFacts(entry: RuntimeEnvironmentStatus | undefined): HostStatusFacts {
  if (!entry) {
    return NO_FACTS
  }
  let facts = factsByStatus.get(entry)
  if (!facts) {
    facts = statusFacts(entry)
    factsByStatus.set(entry, facts)
  }
  return facts
}

export type HostRunLocationView = {
  location: HostRunLocation
  /** The coordinator registry entry that named it, for opening it in Fleet. */
  registry: FleetRegistryHit | null
  /** The host serves its own Fleet (this computer's is on, or the server advertises one). */
  ownFleet: boolean
}

/** Name, kind, pool and trust of a host, as the chip and its tooltip show them. */
export function useHostRunLocation(hostId: ExecutionHostId, fleetOn: boolean): HostRunLocationView {
  const t = useTranslate()
  const parsed = parseExecutionHostId(hostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const name = useAppStore(
    useCallback((s) => selectExecutionHostDisplayLabel(s, hostId, { t }), [hostId, t])
  )
  const isVm = useAppStoreFields(
    ['runtimeEnvironments'],
    (s) =>
      environmentId !== null &&
      s.runtimeEnvironments.some(
        (e) => e.id === environmentId && isEphemeralVmRuntimeEnvironment(e)
      )
  )
  const localCoordinator = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalFleetDashboard === true
  )
  const facts = useRuntimeHostStatusSelector(environmentId, selectStatusFacts)
  const registryIndex = useFleetHostRegistry(fleetOn)
  const registry =
    (environmentId ? registryIndex.byEnvironmentId.get(environmentId) : undefined) ??
    (facts.installationId ? registryIndex.byInstallationId.get(facts.installationId) : undefined) ??
    null
  const ownFleet = parsed?.kind === 'local' ? localCoordinator : facts.coordinator
  const location = resolveHostRunLocation({
    hostId,
    name,
    isVm,
    isCoordinator: ownFleet,
    registered: registry?.facts ?? null
  })
  return { location, registry, ownFleet }
}
