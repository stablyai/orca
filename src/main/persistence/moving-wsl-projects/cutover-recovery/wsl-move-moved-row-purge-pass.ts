/**
 * Runs the moved-row purge after a retention pass, on Windows and inside its rollout only. It reads
 * the journal, the moved-chat record, the environment registry and the catalogs hosts last answered
 * themselves: it never asks a host or wakes a distro.
 */
import type { StorePartsPick } from '../../loading-store/store-parts'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { listHostRepoCatalogSnapshots } from '../../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import {
  readWslDistroRegistrations,
  type WslDistroRegistration
} from '../../../wsl/discovery/wsl-distro-registry-id'
import { isGatedOffWslHost } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { wslMovedRowPurgeOn } from '../../../wsl/host-lifecycle/wsl-moved-row-purge-rollout'
import type { Store } from '../../loading-store/store'
import { canProveRepoIdsNotWslMoved } from '../desktop-state/wsl-moved-chat-record-lookup'
import { listAndRecordWslMovedProjects } from '../desktop-state/wsl-moved-projects'
import { readWslMoveOrchestratorRecords } from '../orchestration/wsl-move-orchestrator-store'
import { scanWslMoveCutovers } from './wsl-move-cutover-journal'
import { wslMovedDistroVerdict } from '../quiescence/wsl-move-moved-distro-check'
import {
  planWslMovedRowPurge,
  type WslMovedRowPurgeHost,
  type WslMovedRowPurgeInput
} from './wsl-move-moved-row-purge'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveRowRef } from './wsl-move-retained-source'
import { noteWslMovedRowPurgeOutcome } from './wsl-moved-row-purge-outcome'

export type WslMovedRowPurgeStore = Pick<
  Store,
  'getRepos' | 'getFolderWorkspaces' | 'flushPendingOrThrowAsync'
> &
  StorePartsPick<{
    hostRepoCatalogSnapshots: 'getHostRepoCatalogSnapshots'
    projects: 'purgeWslMovedRows'
  }> & { getSettings(): { telemetry?: { installId?: string } } }

export type WslMovedRowPurgePassOptions = {
  userDataPath: string
  store: WslMovedRowPurgeStore
  flushTimeoutMs: number
  now: () => Date
}

/** The rows it purged; none off Windows, outside the rollout, or while the record is unprovable. */
export async function runWslMovedRowPurgePass(
  options: WslMovedRowPurgePassOptions
): Promise<WslMoveRowRef[]> {
  const { store } = options
  if (process.platform !== 'win32') {
    return []
  }
  if (!wslMovedRowPurgeOn(store.getSettings().telemetry?.installId)) {
    noteWslMovedRowPurgeOutcome('off')
    return []
  }
  if (!canProveRepoIdsNotWslMoved()) {
    noteWslMovedRowPurgeOutcome('unprovable')
    return []
  }
  try {
    return await purgeWslMovedRows(options)
  } catch (error) {
    noteWslMovedRowPurgeOutcome('failed')
    // The retention pass already landed; a failed flush leaves removed rows to the next save.
    console.warn('[wsl-move] Purging moved project rows failed:', error)
    return []
  }
}

async function purgeWslMovedRows({
  userDataPath,
  store,
  flushTimeoutMs,
  now
}: WslMovedRowPurgePassOptions): Promise<WslMoveRowRef[]> {
  if (![...store.getRepos(), ...store.getFolderWorkspaces()].some((row) => row.orcadRetained)) {
    noteWslMovedRowPurgeOutcome('nothing_retained')
    return []
  }
  // Durably first: the record must name every project whose row leaves before any row does.
  await listAndRecordWslMovedProjects(userDataPath, () => ({
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces()
  }))
  // An unreadable sidecar may hide a replaced or gone distro, so it settles none.
  const records = await readWslMoveOrchestratorRecords(userDataPath, { everyRecord: true })
  // The distro as registered now (reg.exe, never a boot): a re-import the orchestrator hasn't seen
  // yet keeps its old distroId on the environment and its stale stamp.
  const registrations = records && (await readWslDistroRegistrations())
  if (!records || !registrations) {
    noteWslMovedRowPurgeOutcome(records ? 'registry_unreadable' : 'state_unreadable')
    warnPurgeBlockedOnce(
      records ? 'the WSL distro registry is unreadable' : 'the WSL move state file is unreadable'
    )
    return []
  }
  const hosts = await wslMovedRowPurgeHosts(userDataPath, store, (distro, distroId) =>
    isRegisteredAs(registrations, distro, distroId)
  )
  // No await from the plan to the purge: no store write, group delete or journal change lands between.
  const refs = planWslMovedRowPurge({
    cutovers: scanWslMoveCutovers(userDataPath),
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces(),
    hosts,
    ...wslMovedRowPurgeDistroState(records),
    now: now().getTime()
  })
  if (refs.length === 0 || store.parts.projects.purgeWslMovedRows(refs) === 0) {
    noteWslMovedRowPurgeOutcome('none')
    return []
  }
  try {
    await store.flushPendingOrThrowAsync({
      drainToStableGeneration: false,
      signal: AbortSignal.timeout(flushTimeoutMs)
    })
  } finally {
    // The rows left memory either way; derived projects and every window's catalog re-read.
    const { notifyReposChanged } = await import('../../../ipc/repos/repos-changed-notification')
    notifyReposChanged(null)
  }
  noteWslMovedRowPurgeOutcome('purged')
  console.info(`[wsl-move] Purged ${refs.length} moved project row(s) their hosts now hold.`)
  return refs
}

/** Saved WSL hosts (not gated off) with the catalog each last answered itself; never asked. */
export async function wslMovedRowPurgeHosts(
  userDataPath: string,
  store: StorePartsPick<{ hostRepoCatalogSnapshots: 'getHostRepoCatalogSnapshots' }>,
  isCurrentDistro: (distro: string, distroId: string) => boolean
): Promise<WslMovedRowPurgeHost[]> {
  const environments = (await listEnvironments(userDataPath)).filter(
    (environment) => isWslHostRuntimeEnvironment(environment) && !isGatedOffWslHost(environment)
  )
  const snapshots = listHostRepoCatalogSnapshots(store.parts.hostRepoCatalogSnapshots, environments)
  return environments.flatMap((environment) => {
    const snapshot = snapshots[environment.id]
    if (!snapshot || !isWslHostRuntimeEnvironment(environment)) {
      return []
    }
    const { distro, distroId } = environment.orcadDeployment
    return distroId && isCurrentDistro(distro, distroId)
      ? [{ environmentId: environment.id, distro, distroId, snapshot }]
      : []
  })
}

/** Distros whose saved answers may be stale, and the GUIDs replaced distros were accepted under. */
export function wslMovedRowPurgeDistroState(
  records: readonly WslMoveOrchestratorRecord[]
): Pick<WslMovedRowPurgeInput, 'unsettledDistroKeys' | 'acceptedDistroGuids'> {
  return {
    unsettledDistroKeys: new Set(
      records
        .filter(
          (record) =>
            record.state.kind === 'distro-replaced' ||
            record.state.kind === 'distro-gone' ||
            (record.newDistroProjects?.projects.length ?? 0) > 0
        )
        .map((record) => wslMoveJournalKey(record.distro))
    ),
    acceptedDistroGuids: new Map(
      records.flatMap((record) =>
        record.acceptedDistro
          ? [[record.acceptedDistro.migrationId, record.acceptedDistro.distroGuid] as const]
          : []
      )
    )
  }
}

// Passes re-run on every journal change; a blocked purge is worth one line per launch per cause.
const warnedBlocked = new Set<string>()
function warnPurgeBlockedOnce(cause: string): void {
  if (!warnedBlocked.has(cause)) {
    warnedBlocked.add(cause)
    console.warn(`[wsl-move] Moved project rows stay while ${cause}.`)
  }
}

/** Exactly one registration has the host's distro name, under the GUID the host records. */
function isRegisteredAs(
  registrations: readonly WslDistroRegistration[],
  distro: string,
  distroId: string
): boolean {
  const named = registrations.filter(
    (registration) => registration.distro.toLowerCase() === distro.trim().toLowerCase()
  )
  return (
    wslMovedDistroVerdict(registrations, distro, [distroId]) === 'present' &&
    named.length === 1 &&
    named[0].id === distroId
  )
}
