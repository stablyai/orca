/**
 * The move orchestrator's production ports and IPC (D3a). Dark: with the internal WSL hosts gate
 * closed, or until a WSL host service exists, nothing is constructed and the IPC answers empty.
 * Automatic starts also stop when ORCA_WSL_MOVE_AUTO=0; explicit user actions still run.
 */
import { app, ipcMain, type WebContents } from 'electron'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey
} from '../../../shared/wsl-move/wsl-move-cutover'
import {
  WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL,
  type WslMoveOrchestratorRecord,
  type WslMoveOrchestratorUserAction
} from '../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { Store } from '../../persistence/loading-store/store'
import { listWslMoveCutoverChain } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  movedWslDistros,
  releaseWslMovesForNewHostNow,
  turnOnWslMoveRetakeAutomations
} from './wsl-move-new-host-wiring'
import { moveProjectsToWslHost } from '../../persistence/moving-wsl-projects/wsl-move-driver'
import { previewWslMove } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import { wslMoveDistroMappedDrivesLastKnown } from './wsl-move-mapped-drive-ports'
import { onNextWslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { wslMovedDistroVerdict } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-moved-distro-check'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import type {
  WslMoveFinishedMove,
  WslMoveHostReadiness
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { prepareWslMoveHost } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-host-readiness'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { createWslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import {
  trackWslMoveOrchestrator,
  wslMoveOrchestratorEventProps
} from '../../telemetry/wsl-move-orchestrator-telemetry'
import { runTrackedWslMove } from '../../telemetry/wsl-move-telemetry'
import { followWslMovedHostHealth } from '../../telemetry/wsl-move-host-health-telemetry'
import { readWslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'
import {
  wslHostsAcceptNewWork,
  wslHostsGateOpen,
  wslHostsOptedIn,
  wslMoveAutoStartsEnabled
} from '../../wsl/host-lifecycle/wsl-host-gate'
import { wslHostAddRefusal } from '../../wsl/host-lifecycle/wsl-host-add-admission'
import { runAsWslUserAct } from '../../wsl/filesystem/wsl-unc-access-gate'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { onWslHostUserAction } from '../../wsl/host-lifecycle/wsl-host-user-actions'
import { mainWindowWebContents } from '../../window/app-window-registry'
import { sendToMainWindow } from '../../window/app-window-routing'
import {
  isDistroInUse,
  hasKnownWslBridgeProject
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-distro-in-use'
import { addWslHostThenSeedPermission, seedHostPermission } from './wsl-host-desktop-settings-push'
import {
  answerWslMoveSleptPanes,
  noteWslMoveSleptPanesAnswerer,
  requestSleptPanes
} from './wsl-move-orchestrator-slept-panes'
import { wslHostRemovalPending } from './wsl-move-host-connect'
import { wslMoveUserPresence } from './wsl-move-user-away'
import { runWslMoveNotingPause } from './wsl-move-orchestrator-paused-start'
import { wslMoveAutoMovesBridgeProjectsFor } from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import {
  currentWslMoveOrchestrator,
  noteWslMoveProjectOpened,
  startWslMoveOrchestratorWithHostService
} from './wsl-move-orchestrator-start'

export const WSL_MOVE_ORCHESTRATOR_HANDLER_CHANNELS = [
  'wslMoveOrchestrator:list',
  'wslMoveOrchestrator:projectOpened',
  'wslMoveOrchestrator:userAction',
  'wslMoveOrchestrator:answerSleptPanes',
  'wslMoveOrchestrator:sleptPanesReady'
] as const

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
// The R38 Restore is retired: an older window's `restore` is refused like any unknown action.
const USER_ACTIONS: WslMoveOrchestratorUserAction[] = [
  'retry',
  'not-now',
  'decline',
  'remove-not-found',
  'added-on-host',
  'notice-seen'
]

function finishedWslMove(userDataPath: string, distro: string): WslMoveFinishedMove | null {
  const move = listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).findLast(
    (cutover) => WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM
  )
  if (!move) {
    return null
  }
  const { distroGuid } = move.manifest.source
  return { migrationId: move.migrationId, ...(distroGuid ? { distroGuid } : {}) }
}

function isHostReady(distro: string): boolean {
  const key = wslMoveJournalKey(distro)
  return (
    getWslHostService()
      ?.getStatuses()
      .some((status) => wslMoveJournalKey(status.distro) === key && status.state === 'ready') ??
    false
  )
}

function prepareHost(
  store: Pick<Store, 'getSettings'>,
  userDataPath: string,
  distro: string,
  stillWanted: () => boolean
): Promise<WslMoveHostReadiness> {
  const service = getWslHostService()
  if (!service) {
    return Promise.resolve('failed')
  }
  const environmentId = defaultWslOrcadEnvironmentId(distro)
  return prepareWslMoveHost(
    {
      isHostReady,
      removalPending: async () => await wslHostRemovalPending(userDataPath, distro),
      hasHost: async () => (await service.recordForEnvironment(environmentId)) !== null,
      connect: (_distro, request) => service.connect(environmentId, request),
      // Re-checked here: a block learned after the step began must still stop the add.
      add: () =>
        wslHostsAcceptNewWork()
          ? addWslHostThenSeedPermission(
              () => service.add({ distro, startIfStopped: false }),
              (id) => seedHostPermission(userDataPath, store.getSettings(), id)
            )
          : Promise.resolve(wslHostAddRefusal('disabled', 'newWorkPaused'))
    },
    distro,
    stillWanted
  )
}

function publish(records: WslMoveOrchestratorRecord[], choicesLoaded: boolean): void {
  sendToMainWindow(WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL, records, choicesLoaded)
}

function createOrchestrator(
  store: Store,
  driverDeps: () => WslMoveDriverDeps
): WslMoveOrchestrator {
  const userDataPath = app.getPath('userData')
  const sidecar = createWslMoveOrchestratorStore(userDataPath)
  return new WslMoveOrchestrator({
    now: () => Date.now(),
    appVersion: app.getVersion(),
    // A block learned this run, or the setting turned off, stops automatic moves at once.
    autoMoveEnabled: () => wslMoveAutoStartsEnabled(store.getSettings()),
    // Stage 2: the code's rollout for this install, unless a cached policy decides it.
    autoMovesBridgeProjects: () => wslMoveAutoMovesBridgeProjectsFor(store),
    hasBridgeProject: (distro) => hasKnownWslBridgeProject(store, distro),
    prepareHost: (distro, stillWanted) => prepareHost(store, userDataPath, distro, stillWanted),
    isDistroInUse: async (distro, check) =>
      await isDistroInUse(store, userDataPath, distro, () =>
        wslMoveDistroMappedDrivesLastKnown(store, distro, check)
      ),
    hostRemovalPending: async (distro) => await wslHostRemovalPending(userDataPath, distro),
    hasHost: async (distro) =>
      (await getWslHostService()?.recordForEnvironment(defaultWslOrcadEnvironmentId(distro))) !=
      null,
    isHostReady,
    presence: wslMoveUserPresence,
    preview: async (distro, userAsked) =>
      previewWslMove(
        driverDeps(),
        { distro, sleptPanes: await requestSleptPanes() },
        { settleInterrupted: userAsked ? 'finish-now' : 'finish-at-restart' }
      ),
    start: async (distro, stillWanted, fromPreview, initiator, prepare) => {
      const sleptPanes = await requestSleptPanes()
      // The user may have released or snoozed the distro while the window answered.
      if (!stillWanted()) {
        return { outcome: 'refused', code: 'wsl_move_cancelled' }
      }
      await prepare?.()
      // Asked again once the move is prepared, right before it pauses anything.
      return runWslMoveNotingPause({ ...driverDeps(), mayPause: stillWanted }, (deps) =>
        runTrackedWslMove(deps, initiator, (tracked) =>
          moveProjectsToWslHost(tracked, { distro, sleptPanes, ...fromPreview })
        )
      )
    },
    finishedMove: (distro) => finishedWslMove(userDataPath, distro),
    movedDistros: () => movedWslDistros(userDataPath),
    releaseForNewHost: (distro) =>
      releaseWslMovesForNewHostNow(store, userDataPath, distro, driverDeps),
    turnOnRetakeAutomations: (ids) => turnOnWslMoveRetakeAutomations(store, ids),
    checkMovedDistro: async (distro, move) =>
      wslMovedDistroVerdict(await readWslDistroRegistrations(), distro, move.distroGuid),
    load: sidecar.load,
    listKnownDistros: async () =>
      (await readWslDistroRegistrations())?.map((registration) => registration.distro) ?? null,
    save: sidecar.save,
    schedule: (delayMs, run) => {
      const timer = setTimeout(run, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    },
    track: (trigger, record, cause, event) =>
      trackWslMoveOrchestrator(wslMoveOrchestratorEventProps(trigger, record, cause, event)),
    publish,
    runAsUserAct: runAsWslUserAct
  })
}

/** `driverDeps` is the dialog's driver, but its host connect never boots a stopped distro. */
export function registerWslMoveOrchestrator(
  store: Store,
  driverDeps: () => WslMoveDriverDeps
): void {
  for (const channel of WSL_MOVE_ORCHESTRATOR_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  const isMainWindow = (sender: WebContents | undefined): boolean =>
    !!sender && mainWindowWebContents()?.id === sender.id
  // Not setting-gated: a move already in flight when the setting turns off stays visible.
  // Null before construction or while the sidecar is unread: the first full publish is the snapshot.
  ipcMain.handle('wslMoveOrchestrator:list', (): WslMoveOrchestratorRecord[] | null => {
    const orchestrator = currentWslMoveOrchestrator()
    return !wslHostsGateOpen() ? [] : orchestrator?.choicesLoaded ? orchestrator.list() : null
  })
  // T2: the window opened a bridge project of this distro; the orchestrator checks it is running.
  ipcMain.handle(
    'wslMoveOrchestrator:projectOpened',
    (event: { sender?: WebContents }, distro: unknown): void => {
      // Before construction it is held and replayed: the window sends it once per distro change.
      if (
        wslHostsOptedIn(store.getSettings()) &&
        isMainWindow(event.sender) &&
        typeof distro === 'string'
      ) {
        noteWslMoveProjectOpened(distro)
      }
    }
  )
  ipcMain.handle(
    'wslMoveOrchestrator:userAction',
    async (event: { sender?: WebContents }, request: unknown) => {
      const orchestrator = currentWslMoveOrchestrator()
      if (
        !orchestrator ||
        !wslHostsGateOpen() ||
        !isMainWindow(event.sender) ||
        typeof request !== 'object' ||
        request === null ||
        !('distro' in request) ||
        !('action' in request) ||
        typeof request.distro !== 'string'
      ) {
        return null
      }
      const action = USER_ACTIONS.find((candidate) => candidate === request.action)
      // Retry starts a move; Not now stays available after a block or with the setting off.
      if (!action || (action === 'retry' && !wslHostsOptedIn(store.getSettings()))) {
        return null
      }
      const projects = 'projects' in request ? request.projects : undefined
      const keys = Array.isArray(projects)
        ? projects.filter((key): key is string => typeof key === 'string').slice(0, 500)
        : []
      return orchestrator.userAction(request.distro, action, keys)
    }
  )
  ipcMain.handle('wslMoveOrchestrator:sleptPanesReady', (event: { sender?: WebContents }) => {
    if (event.sender && isMainWindow(event.sender)) {
      noteWslMoveSleptPanesAnswerer(event.sender)
    }
  })
  ipcMain.handle(
    'wslMoveOrchestrator:answerSleptPanes',
    (event: { sender?: WebContents }, request: unknown): void => {
      if (
        !isMainWindow(event.sender) ||
        typeof request !== 'object' ||
        request === null ||
        !('requestId' in request) ||
        typeof request.requestId !== 'string' ||
        !('sleptPanes' in request)
      ) {
        return
      }
      answerWslMoveSleptPanes(request.requestId, request.sleptPanes)
    }
  )
  // Dark: nothing is constructed or read while the gate is closed.
  if (!wslHostsGateOpen()) {
    return
  }
  startWslMoveOrchestratorWithHostService(
    () => createOrchestrator(store, driverDeps),
    (created) => {
      // The constructor adopts the sidecar without publishing; parked or failed records show now.
      publish(created.list(), created.choicesLoaded)
      // A distro replaced while Orca was closed is offered now, from the registry alone.
      void created
        .recheckMovedDistros()
        .catch((error: unknown) => console.warn('[wsl-move] Could not check moved distros', error))
      followWslMovedHostHealth(app.getPath('userData'))
      // A Remove is the user declining the host; only their own Add (or Retry) takes it back.
      onWslHostUserAction(async ({ kind, distro }) =>
        kind === 'removed'
          ? await created.releasedByUser(distro, 'removed')
          : created.hostAddedByUser(distro)
      )
      // Once per launch: the first drive answer settled may show a held distro to be unused.
      onNextWslMappedDriveAnswer(() => {
        void created
          .prune()
          .catch((error: unknown) =>
            console.warn('[wsl-move] Could not prune inactive moves', error)
          )
      })
    }
  )
}
