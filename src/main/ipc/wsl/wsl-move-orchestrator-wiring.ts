/**
 * The move orchestrator's production ports and IPC. Dark: with the internal WSL hosts gate
 * closed, or until a WSL host service exists, nothing is constructed and the IPC answers empty.
 * Automatic starts also stop when ORCA_WSL_MOVE_AUTO=0; explicit user actions still run.
 */
import type { WebContents } from 'electron'
import type { WslMovePorts } from './wsl-move-windows'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import {
  WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL,
  type WslMoveOrchestratorRecord,
  type WslMoveOrchestratorUserAction
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { Store } from '../../persistence/loading-store/store'
import { readWslMoveChainSummary } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  movedWslDistros,
  releaseWslMovesForNewHostNow,
  turnOnWslMoveRetakeAutomations
} from './wsl-move-new-host-wiring'
import { moveProjectsToWslHost } from '../../persistence/moving-wsl-projects/wsl-move-driver'
import { previewWslMove } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import {
  readUnsettledWslMove,
  settleWslMoveOnly
} from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-settle'
import {
  wslMoveDistroKnownMappedDrives,
  wslMoveDistroMappedDrivesLastKnown
} from './wsl-move-mapped-drive-ports'
import { mayHaveLocalWslMoveWork } from './wsl-move-local-work'
import { onNextWslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { createWslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import {
  trackWslMoveOrchestrator,
  wslMoveOrchestratorEventProps
} from '../../telemetry/wsl-move-orchestrator-telemetry'
import { runTrackedWslMove } from '../../telemetry/wsl-move-telemetry'
import { runTrackedWslMovePreview } from '../../telemetry/wsl-move-preview-telemetry'
import { followWslMovedHostHealth } from '../../telemetry/wsl-move-host-health-telemetry'
import { readWslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'
import {
  wslHostsGateOpen,
  wslHostsOptedIn,
  wslMoveAutoStartsEnabled
} from '../../wsl/host-lifecycle/wsl-host-gate'
import { runAsWslUserAct } from '../../wsl/filesystem/wsl-unc-access-gate'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { onWslHostUserAction } from '../../wsl/host-lifecycle/wsl-host-user-actions'
import {
  hasUnmovedWslProject,
  isDistroInUse
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-distro-in-use'
import {
  answerWslMoveSleptPanes,
  noteWslMoveSleptPanesAnswerer,
  requestSleptPanes
} from './wsl-move-orchestrator-slept-panes'
import { checkUnopenedWslProjects } from './wsl-move-unopened-projects'
import { withScheduledChatContinues } from './wsl-move-blocking-chats'
import { wslHostRemovalPending, type WslMoveHostConnectMode } from './wsl-move-host-connect'
import { isWslMoveHostReady, prepareWslMoveOrchestratorHost } from './wsl-move-orchestrator-host'
import {
  noteWslMoveFinished,
  wslBridgeProjectsLeft
} from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-failures'
import { wslMoveLeavesProjects } from './wsl-move-leaves-projects'
import { notingGivenBack, notingLeftBehind } from './wsl-move-left-behind-hold'
import { notingUsersPreview, notingUsersStart } from './wsl-move-user-failed-hold'
import { holdOnlineForStoppedMoves } from './wsl-move-stopped-hold-online'
import type { relayedPhoneHold } from './wsl-move-relayed-phones'
import { checkWslMovedDistro } from './wsl-move-distro-identity'
import { runWslMoveNotingPause } from './wsl-move-orchestrator-paused-start'
import { wslMoveAutoMovesBridgeProjectsFor } from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import {
  checkEveryWslMoveDistro,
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

// Restore after a replaced distro is retired: an older window's `restore` is refused like any unknown action.
const USER_ACTIONS: WslMoveOrchestratorUserAction[] = [
  'retry',
  'move-to-new-host',
  'not-now',
  'decline',
  'remove-not-found',
  'added-on-host',
  'notice-seen'
]

function publish(
  { windows }: WslMovePorts,
  records: WslMoveOrchestratorRecord[],
  choicesLoaded: boolean
): void {
  windows.sendToMainWindow(WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL, records, choicesLoaded)
}

function createOrchestrator(
  ports: WslMovePorts,
  store: Store,
  driverDepsFor: WslMoveOrchestratorDriverDeps,
  phoneHold: WslMovePhoneHold
): WslMoveOrchestrator {
  const driverDeps = () => driverDepsFor('automatic')
  const { windows, userDataPath } = ports
  const sidecar = holdOnlineForStoppedMoves(createWslMoveOrchestratorStore(userDataPath))
  return new WslMoveOrchestrator({
    now: () => Date.now(),
    appVersion: ports.appVersion(),
    // A block learned this run, or the setting turned off, stops automatic moves at once.
    autoMoveEnabled: () => wslMoveAutoStartsEnabled(store.getSettings()),
    // Stage 2: the code's rollout for this install, unless a cached policy decides it.
    autoMovesBridgeProjects: () => wslMoveAutoMovesBridgeProjectsFor(store),
    prepareHost: (...request) => prepareWslMoveOrchestratorHost(userDataPath, ...request),
    leavesProjects: wslMoveLeavesProjects,
    isDistroInUse: async (distro, check) =>
      await isDistroInUse(store, userDataPath, distro, () =>
        wslMoveDistroMappedDrivesLastKnown(store, distro, check)
      ),
    hasUnmovedProject: (distro) =>
      hasUnmovedWslProject(store, distro, wslMoveDistroKnownMappedDrives(store, distro).mapped),
    mayHaveWork: async (distro) => {
      const mayHaveWork = await mayHaveLocalWslMoveWork(store, userDataPath, distro)
      if (!mayHaveWork && !wslBridgeProjectsLeft(distro, [])) {
        void noteWslMoveFinished(distro)
      }
      return mayHaveWork
    },
    hostRemovalPending: async (distro) => await wslHostRemovalPending(userDataPath, distro),
    hasHost: async (distro) =>
      (await getWslHostService()?.recordForEnvironment(defaultWslOrcadEnvironmentId(distro))) !=
      null,
    isHostReady: isWslMoveHostReady,
    // Phones first: their wait is counted even while the user is at the computer.
    presence: () => phoneHold() ?? windows.presence(),
    preview: notingUsersPreview((distro, userAsked, initiator, stillWanted) =>
      runTrackedWslMovePreview(distro, initiator, async () => {
        const sleptPanes = await requestSleptPanes(windows, initiator)
        // The user's click connects the host as Move in the dialog does; the start finds it connected.
        const deps = driverDepsFor(userAsked ? 'user' : 'automatic')
        return previewWslMove(
          {
            ...deps,
            ...(initiator === 'auto'
              ? { gateInputs: withScheduledChatContinues(deps.gateInputs) }
              : {}),
            connectHost: async (target) => {
              // Not now since that click: connecting would still start the distro.
              if (!stillWanted()) {
                throw new Error('wsl_move_cancelled')
              }
              return await deps.connectHost(target)
            }
          },
          { distro, sleptPanes },
          { settleInterrupted: userAsked ? 'finish-now' : 'finish-at-restart' }
        )
      }).then((preview) => notingLeftBehind(distro, preview))
    ),
    start: notingUsersStart(async (distro, stillWanted, fromPreview, initiator, prepare) => {
      const sleptPanes = await requestSleptPanes(windows, initiator)
      // The user may have released or snoozed the distro while the window answered.
      if (!(await stillWanted())) {
        return { outcome: 'refused', code: 'wsl_move_cancelled' }
      }
      await prepare?.()
      // Asked again once the move is prepared, right before it pauses anything.
      return runWslMoveNotingPause({ ...driverDeps(), mayPause: stillWanted }, (deps) =>
        runTrackedWslMove(deps, initiator, (tracked) =>
          moveProjectsToWslHost(tracked, { distro, sleptPanes, ...fromPreview })
        ).then((result) => notingLeftBehind(distro, result))
      )
    }),
    finishedMove: (distro) =>
      readWslMoveChainSummary(userDataPath, wslMoveJournalKey(distro)).finished,
    unsettledMove: (distro) => readUnsettledWslMove(userDataPath, distro),
    settleMove: (distro) => settleWslMoveOnly(driverDeps(), distro),
    movedDistros: () => movedWslDistros(userDataPath),
    releaseForNewHost: (distro) =>
      releaseWslMovesForNewHostNow(store, userDataPath, distro, driverDeps).then((release) =>
        notingGivenBack(distro, release)
      ),
    turnOnRetakeAutomations: (ids) => turnOnWslMoveRetakeAutomations(store, ids),
    checkMovedDistro: (distro, move) => checkWslMovedDistro(userDataPath, distro, move),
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
    publish: (records, loaded) => publish(ports, records, loaded),
    runAsUserAct: runAsWslUserAct
  })
}

/** The dialog's driver; with `automatic`, its host connect never boots a stopped distro. */
type WslMoveOrchestratorDriverDeps = (hostConnect: WslMoveHostConnectMode) => WslMoveDriverDeps

type WslMovePhoneHold = () => ReturnType<typeof relayedPhoneHold>

export function registerWslMoveOrchestrator(
  ports: WslMovePorts,
  store: Store,
  driverDeps: WslMoveOrchestratorDriverDeps,
  phoneHold: WslMovePhoneHold
): void {
  for (const channel of WSL_MOVE_ORCHESTRATOR_HANDLER_CHANNELS) {
    ports.registrar.removeHandler(channel)
  }
  const isMainWindow = (sender: WebContents | undefined): boolean =>
    !!sender && ports.windows.isMainWindow(sender.id)
  // Not setting-gated: a move already in flight when the setting turns off stays visible.
  // Null before construction or while the sidecar is unread: the first full publish is the snapshot.
  ports.registrar.handle('wslMoveOrchestrator:list', (): WslMoveOrchestratorRecord[] | null => {
    const orchestrator = currentWslMoveOrchestrator()
    return !wslHostsGateOpen() ? [] : orchestrator?.choicesLoaded ? orchestrator.list() : null
  })
  // The window opened, or restored, a bridge project of this distro; the orchestrator checks it is running.
  ports.registrar.handle(
    'wslMoveOrchestrator:projectOpened',
    (event: { sender?: WebContents }, distro: unknown, byUser: unknown): void => {
      // Before construction it is held and replayed: the window sends it once per distro change.
      if (
        wslHostsOptedIn(store.getSettings()) &&
        isMainWindow(event.sender) &&
        typeof distro === 'string'
      ) {
        noteWslMoveProjectOpened(distro, byUser === true)
      }
    }
  )
  ports.registrar.handle(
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
      // These start a move; Not now stays available after a block or with the setting off.
      const startsMove = action === 'retry' || action === 'move-to-new-host'
      if (!action || (startsMove && !wslHostsOptedIn(store.getSettings()))) {
        return null
      }
      const projects = 'projects' in request ? request.projects : undefined
      const keys = Array.isArray(projects)
        ? projects.filter((key): key is string => typeof key === 'string').slice(0, 500)
        : []
      return orchestrator.userAction(request.distro, action, keys)
    }
  )
  ports.registrar.handle(
    'wslMoveOrchestrator:sleptPanesReady',
    (event: { sender?: WebContents }) => {
      if (event.sender && isMainWindow(event.sender)) {
        noteWslMoveSleptPanesAnswerer(event.sender)
      }
    }
  )
  ports.registrar.handle(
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
    () => createOrchestrator(ports, store, driverDeps, phoneHold),
    (created) => {
      // The constructor adopts the sidecar without publishing; parked or failed records show now.
      publish(ports, created.list(), created.choicesLoaded)
      // A distro replaced while Orca was closed is offered now, from the registry alone.
      void created
        .recheckMovedDistros()
        .catch((error: unknown) => console.warn('[wsl-move] Could not check moved distros', error))
      void checkUnopenedWslProjects(store, app.getPath('userData')).catch((error: unknown) =>
        console.warn('[wsl-move] Could not check unopened projects', error)
      )
      store.onSettingsChanged((updates) => {
        if ('experimentalWslHosts' in updates && wslMoveAutoStartsEnabled(store.getSettings())) {
          created.resumeWaits()
          if (ports.windows.mainWindow()) {
            checkEveryWslMoveDistro()
          }
        }
      })
      followWslMovedHostHealth(ports.userDataPath)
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
