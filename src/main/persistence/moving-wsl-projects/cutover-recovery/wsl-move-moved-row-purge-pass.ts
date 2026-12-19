/**
 * Runs the moved-row purge after a retention pass, on Windows and inside its rollout only. It reads
 * the journal, the moved-chat record, the environment registry and the catalogs hosts last answered
 * themselves: it never asks a host or wakes a distro (E9).
 */
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { listHostRepoCatalogSnapshots } from '../../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import { isGatedOffWslHost } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { wslMovedRowPurgeOn } from '../../../wsl/host-lifecycle/wsl-moved-row-purge-rollout'
import type { Store } from '../../loading-store/store'
import { canProveRepoIdsNotWslMoved } from '../desktop-state/wsl-moved-chat-record-lookup'
import { listAndRecordWslMovedProjects } from '../desktop-state/wsl-moved-projects'
import { readWslMoveOrchestratorRecords } from '../orchestration/wsl-move-orchestrator-store'
import { scanWslMoveCutovers } from './wsl-move-cutover-journal'
import { planWslMovedRowPurge, type WslMovedRowPurgeHost } from './wsl-move-moved-row-purge'
import type { WslMoveRowRef } from './wsl-move-retained-source'

export type WslMovedRowPurgeStore = Pick<
  Store,
  | 'getRepos'
  | 'getFolderWorkspaces'
  | 'getHostRepoCatalogSnapshots'
  | 'getSettings'
  | 'purgeWslMovedRows'
  | 'flushPendingOrThrowAsync'
>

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
  const { userDataPath, store } = options
  if (
    process.platform !== 'win32' ||
    !wslMovedRowPurgeOn(store.getSettings().telemetry?.installId) ||
    !canProveRepoIdsNotWslMoved()
  ) {
    return []
  }
  // Durably first: the record must name every project whose row leaves before any row does.
  await listAndRecordWslMovedProjects(userDataPath, () => ({
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces()
  }))
  const environments = (await listEnvironments(userDataPath)).filter(
    (environment) => isWslHostRuntimeEnvironment(environment) && !isGatedOffWslHost(environment)
  )
  const snapshots = listHostRepoCatalogSnapshots(store, environments)
  const hosts: WslMovedRowPurgeHost[] = environments.flatMap((environment) => {
    const snapshot = snapshots[environment.id]
    return snapshot && isWslHostRuntimeEnvironment(environment)
      ? [{ environmentId: environment.id, distro: environment.orcadDeployment.distro, snapshot }]
      : []
  })
  const waitingDistroKeys = new Set(
    (await readWslMoveOrchestratorRecords(userDataPath))
      .filter((record) => (record.newDistroProjects?.projects.length ?? 0) > 0)
      .map((record) => wslMoveJournalKey(record.distro))
  )
  // No await from the plan to the purge: no store write, group delete or journal change lands between.
  const refs = planWslMovedRowPurge({
    cutovers: scanWslMoveCutovers(userDataPath),
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces(),
    hosts,
    waitingDistroKeys,
    now: options.now().getTime()
  })
  if (refs.length === 0 || store.purgeWslMovedRows(refs) === 0) {
    return []
  }
  await store.flushPendingOrThrowAsync({
    drainToStableGeneration: false,
    signal: AbortSignal.timeout(options.flushTimeoutMs)
  })
  console.info(`[wsl-move] Purged ${refs.length} moved project row(s) their hosts now hold.`)
  return refs
}
