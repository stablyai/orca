import {
  flushWslMoveProfile,
  flushWslMoveWindows
} from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-main-rewrite-stores'
/** Production ports for a replaced distro: the moved distros to check at startup, and the Move to a new host. */
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import { WSL_MOVE_CUTOVER_PHASES, wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMovedProjectKey, type WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import { currentWslMoveOrchestrator } from './wsl-move-orchestrator-start'
import { readWslMoveOrchestratorRecords } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import { scanWslMoveCutovers } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  releaseWslMovesForNewHost,
  type WslMoveNewHostRelease
} from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-new-host-release'
import { wslMoveRowKey } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-retained-source'
import type { Store } from '../../persistence/loading-store/store'
import { forgetOtherDistrosHostRepoCatalog } from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import { isLocalWslMoveRow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { setWslHostDistroId } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { readWslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'
import { readWslFoldersPresent } from './wsl-move-new-host-folders'
import { runWslMoveHostAutomationsExclusive } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-host-automations-lock'
import {
  applyWslMoveAutomationStatesHere,
  type WslMoveHostAutomationPorts
} from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-undo-host-automations'
import { readWslMoveNewHostWhenReady } from './wsl-move-new-host-ready'
import { readWslDistroRunningState } from '../../wsl/discovery/wsl-background-distro-gate'
import { isNoBootRefusal } from '../../wsl/orcad/connection/wsl-orcad-connection-errors'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-environment-id'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import {
  isWslMoveWindowInputBack,
  isWslMoveWindowWriteHeld,
  lockWslMoveWindows,
  reloadWslMoveWindowsNow,
  unlockWslMoveWindows
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { unsavedFilesReloadLoses } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-unsaved-text'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/**
 * The moved list without the projects the user removed after a replaced distro lacked them. At
 * startup the list is read before the orchestrator exists, so the saved records answer then.
 */
export async function withoutRemovedWslMovedProjects(
  projects: WslMovedProject[],
  userDataPath: string
): Promise<WslMovedProject[]> {
  const records =
    currentWslMoveOrchestrator()?.list() ??
    (await readWslMoveOrchestratorRecords(userDataPath)) ??
    []
  return filterRemovedWslMovedProjects(projects, records)
}

export function filterRemovedWslMovedProjects(
  projects: WslMovedProject[],
  records: readonly WslMoveOrchestratorRecord[]
): WslMovedProject[] {
  const removed = new Set(
    records.flatMap((record) =>
      (record.newDistroProjects?.projects ?? [])
        .filter((project) => project.removed)
        .map((project) =>
          wslMovedProjectKey({ ...project, distro: wslMoveJournalKey(record.distro) })
        )
    )
  )
  return removed.size === 0
    ? projects
    : projects.filter(
        (project) =>
          !removed.has(
            wslMovedProjectKey({ ...project, distro: wslMoveJournalKey(project.distro) })
          )
      )
}

/** One name per distro with a committed move. */
export function movedWslDistros(userDataPath: string): string[] {
  const byKey = new Map<string, string>()
  for (const cutover of scanWslMoveCutovers(userDataPath)) {
    if (WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM) {
      byKey.set(cutover.journalKey, cutover.manifest.source.distro)
    }
  }
  return [...byKey.values()]
}

type NewHostStore = Pick<
  Store,
  | 'getWorkspaceSession'
  | 'getRepos'
  | 'getFolderWorkspaces'
  | 'listAutomations'
  | 'updateAutomations'
  | 'flushPendingOrThrowAsync'
> &
  StorePartsPick<{
    automations: 'advanceAutomationNextRuns'
    hostRepoCatalogSnapshots: 'getHostRepoCatalogSnapshots' | 'setHostRepoCatalogSnapshot'
  }>

/**
 * A re-take is starting: the automations its dropped moves turned off here turn back on, so the
 * move carries them to the host enabled. Never earlier, so a re-take that never starts runs none.
 */
export async function turnOnWslMoveRetakeAutomations(
  store: NewHostStore,
  ids: readonly string[]
): Promise<void> {
  await runWslMoveHostAutomationsExclusive(async () => {
    await applyWslMoveAutomationStatesHere(
      wslMoveAutomationsHere(store),
      Object.fromEntries(ids.map((id) => [id, true]))
    )
  })
}

/** This profile's automation writes, as a re-take turns its dropped moves' copies back on. */
export function wslMoveAutomationsHere(store: NewHostStore): WslMoveHostAutomationPorts {
  return {
    listHere: () => store.listAutomations(),
    setHere: (updates) => {
      const results = store.updateAutomations(
        updates.map(({ id, enabled }) => ({ id, updates: { enabled } }))
      )
      const applied: { id: string; enabled: boolean }[] = []
      let error: unknown
      results.forEach((result, index) => {
        if ('error' in result) {
          error ??= result.error
        } else {
          applied.push(updates[index])
        }
      })
      return error === undefined ? { applied } : { applied, error }
    },
    advanceHere: (ids) => {
      if (ids.length > 0) {
        store.parts.automations.advanceAutomationNextRuns(new Set(ids))
      }
    },
    flushHere: () => flushWslMoveProfile(store)
  }
}

export function releaseWslMovesForNewHostNow(
  store: NewHostStore,
  userDataPath: string,
  distro: string,
  driverDeps: () => WslMoveDriverDeps
): Promise<WslMoveNewHostRelease> {
  return releaseWslMovesForNewHost(userDataPath, distro, {
    // The user's Connect, without booting: on a replaced distro it deploys and pairs the new
    // server. Then the orchestrator's driver reads the host, which never boots a distro either.
    readHost: () =>
      readWslMoveNewHostWhenReady({
        readOnce: async () => {
          try {
            await getWslHostService()?.connect(defaultWslOrcadEnvironmentId(distro), {
              noBoot: true,
              acceptReplacedDistro: true
            })
          } catch (error) {
            if (isNoBootRefusal(error)) {
              return 'stopped'
            }
            throw error
          }
          const host = await driverDeps().connectHost(distro)
          return host && host !== 'no-answer'
            ? { environmentId: host.environmentId, holding: await host.readHolding() }
            : null
        },
        runningState: () => readWslDistroRunningState(distro, { startedAfter: performance.now() }),
        now: Date.now,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      }),
    readRegistrations: () => readWslDistroRegistrations(),
    foldersPresent: (environmentId, paths) => readWslFoldersPresent(environmentId, distro, paths),
    adoptDistroGuid: async (environmentId, distroGuid) => {
      await setWslHostDistroId(userDataPath, environmentId, distroGuid)
      // An earlier Connect may already have saved the new distro's own lists; those stay.
      forgetOtherDistrosHostRepoCatalog(
        store.parts.hostRepoCatalogSnapshots,
        environmentId,
        distroGuid
      )
    },
    localRowKeys: () =>
      new Set([
        ...store
          .getRepos()
          .filter(isLocalWslMoveRow)
          .map(({ id }) => wslMoveRowKey({ kind: 'repo', id })),
        ...store
          .getFolderWorkspaces()
          .filter(isLocalWslMoveRow)
          .map(({ id }) => wslMoveRowKey({ kind: 'folder', id }))
      ]),
    lockWindow: async () => {
      const { saved, unsavedFiles } = await lockWslMoveWindows('give-back')
      // A later window save can remove an earlier draft, so the store has the last word.
      if (
        !saved ||
        isWslMoveWindowWriteHeld() ||
        unsavedFilesReloadLoses(unsavedFiles).length > 0
      ) {
        throw new Error('window_not_saved')
      }
      const flushed = flushWslMoveWindows()
      if (flushed) {
        await flushed
        if (isWslMoveWindowInputBack()) {
          throw new Error('window_not_saved')
        }
      }
    },
    unlockWindow: unlockWslMoveWindows,
    reloadWindow: reloadWslMoveWindowsNow
  })
}
