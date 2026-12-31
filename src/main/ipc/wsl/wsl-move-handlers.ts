/**
 * IPC for a WSL move: the move itself (preview, start, cancel) and the renderer half of a committed
 * move's desktop rewrite. Every channel answers empty / refuses while the internal WSL hosts gate
 * is closed, before it touches anything. Bringing a moved project back here is retired.
 */
import type { WebContents } from 'electron'
import type { WslMoveRegistrar } from './wsl-move-windows'
import type {
  WslMovePendingRendererRewrite,
  WslMoveRecordStoreRewrittenResult
} from '#shared/wsl-move/wsl-move-renderer-rewrite-types'
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveResult,
  WslMoveUnfinished
} from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import { parseWslMoveRequest } from '#shared/wsl-move/wsl-move-request'
import {
  listPendingWslMoveRendererRewrites,
  recordWslMoveRendererStoreRewritten
} from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite'
import {
  cancelWslMove,
  isAnyWslMoveRunning
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { moveProjectsToWslHost } from '../../persistence/moving-wsl-projects/wsl-move-driver'
import { previewWslMove } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { listUnfinishedWslMoves } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-host-automations-rewrite'
import { runTrackedWslMove } from '../../telemetry/wsl-move-telemetry'
import { notingLeftBehind } from './wsl-move-left-behind-hold'
import { wslMoveLeavesProjects } from './wsl-move-leaves-projects'
import { holdingForOpenWork, notingUserMove } from './wsl-move-user-failed-hold'
import { runTrackedWslMovePreview } from '../../telemetry/wsl-move-preview-telemetry'
import { currentWslMoveOrchestrator } from './wsl-move-orchestrator-start'
import { readWslBridgeDistroRegistrations } from '../../wsl/discovery/wsl-bridge-distro-registrations'

import {
  wslHostsAcceptNewWork,
  wslHostsGateOpen,
  wslHostsOptedIn,
  wslHostsServing
} from '../../wsl/host-lifecycle/wsl-host-gate'

type WslHostsSetting = Parameters<typeof wslHostsOptedIn>[0]

const WSL_MOVE_HANDLER_CHANNELS = [
  'wslMove:listPendingRendererRewrites',
  'wslMove:recordStoreRewritten',
  'wslMove:preview',
  'wslMove:start',
  'wslMove:cancel',
  'wslMove:listUnfinished',
  'wslMove:isRunning',
  'wslMove:distroRegistrations'
] as const

type RendererEvent = { sender?: Pick<WebContents, 'id' | 'session'> }

export function registerWslMoveHandlers(
  registrar: WslMoveRegistrar,
  userDataPath: string,
  /** The renderer stores live in the main window's storage; another window's copy is not them. */
  isMainWindowRenderer: (senderId: number) => boolean,
  /** Built per call, only once the gate is open. */
  driverDeps?: () => WslMoveDriverDeps,
  /** The user's settings: the WSL hosts setting governs new moves; with it off, moved projects keep serving. */
  readSettings: () => WslHostsSetting = () => ({ experimentalWslHosts: true })
): void {
  for (const channel of WSL_MOVE_HANDLER_CHANNELS) {
    registrar.removeHandler(channel)
  }
  registrar.handle('wslMove:listPendingRendererRewrites', (): WslMovePendingRendererRewrite[] =>
    listPendingWslMoveRendererRewrites(userDataPath)
  )
  registrar.handle(
    'wslMove:recordStoreRewritten',
    (event: RendererEvent, request: unknown): WslMoveRecordStoreRewrittenResult => {
      // Renderer input: anything but two strings is an unknown store.
      if (
        typeof request !== 'object' ||
        request === null ||
        !('migrationId' in request) ||
        !('storeId' in request) ||
        typeof request.migrationId !== 'string' ||
        typeof request.storeId !== 'string'
      ) {
        return { recorded: false, reason: 'unknown-store' }
      }
      const sender = event.sender
      if (!sender || !isMainWindowRenderer(sender.id)) {
        return { recorded: false, reason: 'not-main-window' }
      }
      return recordWslMoveRendererStoreRewritten(
        userDataPath,
        { migrationId: request.migrationId, storeId: request.storeId },
        () => sender.session?.flushStorageData()
      )
    }
  )
  registerWslMoveDriverHandlers(
    registrar,
    userDataPath,
    isMainWindowRenderer,
    driverDeps,
    readSettings
  )
}

function registerWslMoveDriverHandlers(
  registrar: WslMoveRegistrar,
  userDataPath: string,
  isMainWindowRenderer: (senderId: number) => boolean,
  driverDeps: (() => WslMoveDriverDeps) | undefined,
  readSettings: () => WslHostsSetting
): void {
  // Gate first: with it closed, no dependency is built and nothing is read. A new move also needs
  // no block learned this run; cancelling a running one never does.
  const refuseUnlessOpen = (
    event: RendererEvent,
    gate: () => boolean = wslHostsAcceptNewWork
  ): WslMoveRefusal | null => {
    if (!gate() || !driverDeps) {
      return { outcome: 'refused', code: 'wsl_move_unavailable' }
    }
    const sender = event.sender
    return sender && isMainWindowRenderer(sender.id)
      ? null
      : { outcome: 'refused', code: 'wsl_move_unavailable', detail: 'not-main-window' }
  }
  // A new move is new work: with the setting off it is refused, as serve-only refuses it.
  const refuseNewMove = (event: RendererEvent): WslMoveRefusal | null =>
    refuseUnlessOpen(event) ??
    (wslHostsOptedIn(readSettings())
      ? null
      : { outcome: 'refused', code: 'wsl_move_unavailable', detail: 'wsl-hosts-off' })
  registrar.handle(
    'wslMove:preview',
    async (event: RendererEvent, request: unknown): Promise<WslMovePreview> => {
      const parsed = parseWslMoveRequest(request)
      const refused = refuseNewMove(event)
      if (refused || !parsed || !driverDeps) {
        return refused ?? invalidRequest()
      }
      const preview = await notingUserMove(parsed.distro, false, () =>
        runTrackedWslMovePreview(parsed.distro, 'user', () => previewWslMove(driverDeps(), parsed))
      )
      if (!wslMoveLeavesProjects(parsed.distro, preview)) {
        currentWslMoveOrchestrator()?.userPreviewed(parsed.distro, preview)
      }
      notingLeftBehind(parsed.distro, preview)
      return offerReplacedDistro(
        parsed.distro,
        await holdingForOpenWork(parsed.distro, preview, recordOf(parsed.distro))
      )
    }
  )
  registrar.handle(
    'wslMove:start',
    async (event: RendererEvent, request: unknown): Promise<WslMoveResult> => {
      const parsed = parseWslMoveRequest(request)
      const refused = refuseNewMove(event)
      if (refused || !parsed || !driverDeps) {
        return refused ?? invalidRequest()
      }
      const result = await notingUserMove(parsed.distro, true, () =>
        runTrackedWslMove(driverDeps(), 'user', (deps) => moveProjectsToWslHost(deps, parsed))
      )
      notingLeftBehind(parsed.distro, result)
      // A move from a project's menu bypasses the orchestrator, which must still watch for its distro being replaced.
      if (result.outcome === 'moved') {
        currentWslMoveOrchestrator()?.userMoveEnded(parsed.distro, {
          migrationId: result.migrationId,
          all: !wslMoveLeavesProjects(parsed.distro, result)
        })
      }
      return offerReplacedDistro(
        parsed.distro,
        await holdingForOpenWork(parsed.distro, result, recordOf(parsed.distro))
      )
    }
  )
  registrar.handle('wslMove:listUnfinished', (): WslMoveUnfinished[] =>
    wslHostsServing() ? listUnfinishedWslMoves(userDataPath) : []
  )
  // The bridge cards' "is this distro registered": reg.exe only, one read per minute for all windows.
  // Serving, not new work: the cards still show in serve-only, as listUnfinished does.
  registrar.handle('wslMove:distroRegistrations', (_event, request: unknown) =>
    wslHostsServing()
      ? readWslBridgeDistroRegistrations({
          fresh:
            typeof request === 'object' &&
            request !== null &&
            'fresh' in request &&
            request.fresh === true
        })
      : null
  )
  // The quit prompt's question; a quit now loses the run, which the next launch undoes.
  registrar.handle('wslMove:isRunning', (): boolean => wslHostsGateOpen() && isAnyWslMoveRunning())
  registrar.handle(
    'wslMove:cancel',
    (event: RendererEvent, distro: unknown): boolean =>
      refuseUnlessOpen(event, wslHostsGateOpen) === null &&
      typeof distro === 'string' &&
      cancelWslMove(distro)
  )
}

function recordOf(distro: string): WslMoveOrchestratorRecord | undefined {
  const key = wslMoveJournalKey(distro)
  return currentWslMoveOrchestrator()
    ?.list()
    .find((record) => wslMoveJournalKey(record.distro) === key)
}

/** The dialog says why it refused; the host's row must then show Move to host. */
function offerReplacedDistro<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T
): T {
  if (result.outcome === 'refused' && result.code === 'wsl_move_distro_replaced') {
    currentWslMoveOrchestrator()?.userMoveEnded(distro, 'distro-replaced')
  }
  return result
}

function invalidRequest(): WslMoveRefusal {
  return { outcome: 'refused', code: 'wsl_move_unavailable', detail: 'invalid-request' }
}
