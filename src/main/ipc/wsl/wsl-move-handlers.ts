/**
 * IPC for a WSL move: the move itself (preview, start, cancel) and the renderer half of a committed
 * move's desktop rewrite. Every channel answers empty / refuses while the internal WSL hosts gate
 * is closed, before it touches anything. Bringing a moved project back here is retired.
 */
import { ipcMain, type WebContents } from 'electron'
import type {
  WslMovePendingRendererRewrite,
  WslMoveRecordStoreRewrittenResult
} from '#shared/wsl-move/wsl-move-renderer-rewrite-types'
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveRequest,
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
import { wslMoveRowKey } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-retained-source'
import {
  readWslMoveUntakenProjects,
  wslMoveRefsOf
} from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-untaken-projects'
import { moveProjectsToWslHost } from '../../persistence/moving-wsl-projects/wsl-move-driver'
import { previewWslMove } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { listUnfinishedWslMoves } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-host-automations-rewrite'
import { runTrackedWslMove } from '../../telemetry/wsl-move-telemetry'
import { notingLeftBehind } from './wsl-move-left-behind-hold'
import { wslMoveDistroMappedDrivesLastKnown } from './wsl-move-mapped-drive-ports'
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

export const WSL_MOVE_HANDLER_CHANNELS = [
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
  getUserDataPath: () => string,
  /** The renderer stores live in the main window's storage; another window's copy is not them. */
  isMainWindowRenderer: (senderId: number) => boolean,
  /** Built per call, only once the gate is open. */
  driverDeps?: () => WslMoveDriverDeps,
  /** The user's settings: the WSL hosts setting governs new moves; with it off, moved projects keep serving. */
  readSettings: () => WslHostsSetting = () => ({ experimentalWslHosts: true })
): void {
  for (const channel of WSL_MOVE_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.handle('wslMove:listPendingRendererRewrites', (): WslMovePendingRendererRewrite[] =>
    listPendingWslMoveRendererRewrites(getUserDataPath())
  )
  ipcMain.handle(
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
        getUserDataPath(),
        { migrationId: request.migrationId, storeId: request.storeId },
        () => sender.session.flushStorageData()
      )
    }
  )
  registerWslMoveDriverHandlers(getUserDataPath, isMainWindowRenderer, driverDeps, readSettings)
}

const wholeDistro = ({ repoIds, folderWorkspaceIds }: WslMoveRequest): boolean =>
  repoIds === undefined && folderWorkspaceIds === undefined

/**
 * Whether a ready check or a finished move leaves nothing else a move could take. The dialog names
 * its projects, even when they are all there are.
 */
function coversEveryProject(
  userDataPath: string,
  driverDeps: () => WslMoveDriverDeps,
  request: WslMoveRequest,
  result: WslMovePreview | Extract<WslMoveResult, { outcome: 'moved' }>
): boolean {
  if ('later' in result && result.later?.length) {
    return false
  }
  if (result.outcome !== 'moved' && (wholeDistro(request) || result.outcome !== 'ready')) {
    return wholeDistro(request)
  }
  try {
    const { repoIds = [], folderWorkspaceIds = [] } = request
    const known = new Set([
      // Read after the move, so one it named and still left counts as left.
      ...(result.outcome === 'moved'
        ? (result.heldByHost ?? [])
        : wslMoveRefsOf({ repoIds, folderWorkspaceIds })
      ).map(wslMoveRowKey),
      ...(result.refused ?? []).map(({ kind, id }) =>
        wslMoveRowKey({ kind: kind === 'repo' ? 'repo' : 'folder', id })
      )
    ])
    const catalog = driverDeps().readCatalog()
    // Not the check's or the move's own: those name only the drives of the picked projects.
    const mappedDrives = wslMoveDistroMappedDrivesLastKnown(
      {
        getRepos: () => [...catalog.repos],
        getFolderWorkspaces: () => [...catalog.folderWorkspaces]
      },
      request.distro
    )
    return (
      mappedDrives !== 'unverifiable' &&
      readWslMoveUntakenProjects(userDataPath, catalog, request.distro, {
        mappedDrives
      }).untaken.every((ref) => known.has(wslMoveRowKey(ref)))
    )
  } catch (error) {
    console.warn('[wsl-move] Could not tell whether any project is left:', error)
    return false
  }
}

function registerWslMoveDriverHandlers(
  getUserDataPath: () => string,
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
  ipcMain.handle(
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
      const whole = coversEveryProject(getUserDataPath(), driverDeps, parsed, preview)
      if (whole) {
        currentWslMoveOrchestrator()?.userPreviewed(parsed.distro, preview)
      }
      notingLeftBehind(parsed.distro, preview, whole)
      return offerReplacedDistro(
        parsed.distro,
        await holdingForOpenWork(parsed.distro, preview, recordOf(parsed.distro))
      )
    }
  )
  ipcMain.handle(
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
      notingLeftBehind(parsed.distro, result, wholeDistro(parsed))
      // A move from a project's menu bypasses the orchestrator, which must still watch for its distro being replaced.
      if (result.outcome === 'moved') {
        currentWslMoveOrchestrator()?.userMoveEnded(parsed.distro, {
          migrationId: result.migrationId,
          all: coversEveryProject(getUserDataPath(), driverDeps, parsed, result)
        })
      }
      return offerReplacedDistro(
        parsed.distro,
        await holdingForOpenWork(parsed.distro, result, recordOf(parsed.distro))
      )
    }
  )
  ipcMain.handle('wslMove:listUnfinished', (): WslMoveUnfinished[] =>
    wslHostsServing() ? listUnfinishedWslMoves(getUserDataPath()) : []
  )
  // The bridge cards' "is this distro registered": reg.exe only, one read per minute for all windows.
  // Serving, not new work: the cards still show in serve-only, as listUnfinished does.
  ipcMain.handle('wslMove:distroRegistrations', (_event, request: unknown) =>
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
  ipcMain.handle('wslMove:isRunning', (): boolean => wslHostsGateOpen() && isAnyWslMoveRunning())
  ipcMain.handle(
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
