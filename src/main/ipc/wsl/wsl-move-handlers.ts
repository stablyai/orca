/**
 * IPC for a WSL move: the move itself (preview, start, cancel) and the renderer half of a committed
 * move's desktop rewrite. Every channel answers empty / refuses while the internal WSL hosts gate
 * is closed, before it touches anything. Bringing a moved project back here is retired.
 */
import { ipcMain, type WebContents } from 'electron'
import type {
  WslMovePendingRendererRewrite,
  WslMoveRecordStoreRewrittenResult
} from '../../../shared/wsl-move/wsl-move-renderer-rewrite-types'
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveResult,
  WslMoveUnfinished
} from '../../../shared/wsl-move/wsl-move-driver-types'
import { parseWslMoveRequest } from '../../../shared/wsl-move/wsl-move-request'
import type { WslMoveUseLocallyResult } from '../../../shared/wsl-move/wsl-moved-project'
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
import { currentWslMoveOrchestrator } from './wsl-move-orchestrator-start'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveNewDistroProjectKey } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-new-distro-projects'
import { addWslMovedProjectsOnHost } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-add-on-host'
import type { WslMoveAddOnHostResult } from '../../../shared/wsl-move/wsl-move-orchestrator-types'
import { runAsWslUserAct } from '../../wsl/filesystem/wsl-unc-access-gate'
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
  'wslMove:useProjectHereAgain',
  'wslMove:distroRegistrations',
  'wslMove:addOnHost'
] as const

type RendererEvent = { sender?: Pick<WebContents, 'id' | 'session'> }

export const WSL_MOVE_USE_HERE_RETIRED_MESSAGE =
  'Use on this computer again is no longer available. The project stays on its WSL host; remove the host to remove it from Orca.'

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
  // Kept registered so a call gets a clear refusal rather than a missing-handler error.
  ipcMain.handle('wslMove:useProjectHereAgain', (): WslMoveUseLocallyResult => ({
    released: false,
    reason: 'retired',
    detail: WSL_MOVE_USE_HERE_RETIRED_MESSAGE
  }))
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
      return (
        refuseNewMove(event) ??
        (parsed && driverDeps ? previewWslMove(driverDeps(), parsed) : invalidRequest())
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
      const result = await runTrackedWslMove(driverDeps(), 'user', (deps) =>
        moveProjectsToWslHost(deps, parsed)
      )
      // A move from a project's menu bypasses the orchestrator; R38 must still check its distro.
      if (result.outcome === 'moved') {
        currentWslMoveOrchestrator()?.userMoveCommitted(parsed.distro)
      }
      return result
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
  // R38 Add on host: the user's click, so its connect may start the distro.
  ipcMain.handle(
    'wslMove:addOnHost',
    async (event: RendererEvent, request: unknown): Promise<WslMoveAddOnHostResult> => {
      const parsed = parseAddOnHostRequest(request)
      if (refuseUnlessOpen(event, wslHostsServing) || !parsed || !driverDeps) {
        return { outcome: 'failed', reason: 'unavailable' }
      }
      // Only what the line offers: a folder the new distro has, not added yet.
      const offered = new Set(
        currentWslMoveOrchestrator()
          ?.list()
          .find((record) => wslMoveJournalKey(record.distro) === wslMoveJournalKey(parsed.distro))
          ?.newDistroProjects?.projects.filter(
            (project) => project.folder === 'present' && !project.added
          )
          .map(wslMoveNewDistroProjectKey)
      )
      const projects = parsed.projects.filter((key) => offered.has(key))
      const deps = driverDeps()
      const result = await runAsWslUserAct(parsed.distro, () =>
        addWslMovedProjectsOnHost(getUserDataPath(), parsed.distro, projects, {
          connectHost: () => deps.connectHost(parsed.distro),
          now: () => new Date()
        })
      )
      if (result.outcome === 'added') {
        const onHost = [...result.added, ...result.onHostElsewhere]
        if (onHost.length > 0) {
          await currentWslMoveOrchestrator()?.userAction(parsed.distro, 'added-on-host', onHost)
        }
      }
      return result
    }
  )
  ipcMain.handle(
    'wslMove:cancel',
    (event: RendererEvent, distro: unknown): boolean =>
      refuseUnlessOpen(event, wslHostsGateOpen) === null &&
      typeof distro === 'string' &&
      cancelWslMove(distro)
  )
}

function parseAddOnHostRequest(request: unknown): { distro: string; projects: string[] } | null {
  if (
    typeof request !== 'object' ||
    request === null ||
    !('distro' in request) ||
    typeof request.distro !== 'string' ||
    !('projects' in request) ||
    !Array.isArray(request.projects)
  ) {
    return null
  }
  const projects = request.projects
    .filter((key): key is string => typeof key === 'string')
    .slice(0, 500)
  return { distro: request.distro, projects }
}

function invalidRequest(): WslMoveRefusal {
  return { outcome: 'refused', code: 'wsl_move_unavailable', detail: 'invalid-request' }
}
