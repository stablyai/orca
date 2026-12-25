import { BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from '../../ports/advertised-url-watcher'
import type {
  WorkspacePortAdvertisedUrlChangedEvent,
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortPageProbeRequest,
  WorkspacePortPageProbeResult,
  WorkspacePortScanRequest,
  WorkspacePortScanResult
} from '../../../shared/workspace/ports/workspace-ports'
import {
  getCachedStoreWorkspacePortProbes,
  hasStoreWorkspacePortProbe,
  killWorkspacePort,
  scanWorkspacePortProbes
} from '../../ports/workspace-port-ownership'
import { skippedWorkspacePortScan } from '../../ports/local-workspace-port-scanner'
import { probeWorkspacePortPage } from '../../ports/workspace-port-page-probe'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

type WorkspacePortHandlersOptions = {
  advertisedUrlEvents?: Pick<AdvertisedUrlWatcher, 'onDidChange'>
  getWindows?: () => BrowserWindow[]
}

let unsubscribeAdvertisedUrlChanges: (() => void) | null = null

export function registerWorkspacePortIpcHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const inFlightScans = new Map<
    string,
    { result: Promise<WorkspacePortScanResult>; queued: boolean }
  >()

  ipc.handle(
    'workspacePorts:scan',
    (_event, rawArgs?: unknown): Promise<WorkspacePortScanResult> => {
      const args = parseScanRequest(rawArgs)
      const probeCache = getCachedStoreWorkspacePortProbes(store, args?.repoId)
      // Only real scans observe listeners. PTY activation must share a poll's observation.
      const skipped = skippedWorkspacePortScan(probeCache.probes, { background: args?.background })
      if (skipped) {
        return Promise.resolve(skipped)
      }
      const key = probeCache.cacheKey
      const existing = inFlightScans.get(key)
      if (existing && (!args?.fresh || existing.queued)) {
        return existing.result
      }

      // Refresh and post-stop scans need a listener observation that starts after the request.
      const observe = (): Promise<WorkspacePortScanResult> =>
        scanWorkspacePortProbes(probeCache.probes, { probeCache })
      const observeNext = (): Promise<WorkspacePortScanResult> => {
        scan.queued = false
        return observe()
      }
      const scan = {
        queued: Boolean(existing),
        result: (existing ? existing.result.then(observeNext, observeNext) : observe()).finally(
          () => {
            if (inFlightScans.get(key) === scan) {
              inFlightScans.delete(key)
            }
          }
        )
      }
      inFlightScans.set(key, scan)
      return scan.result
    }
  )

  ipc.handle(
    'workspacePorts:kill',
    async (_event, rawArgs?: unknown): Promise<WorkspacePortKillResult> => {
      const args = parseKillRequest(rawArgs)
      if (!args) {
        return { ok: false, reason: 'Invalid process or port.' }
      }
      return killWorkspacePort(store, args)
    }
  )

  ipc.handle(
    'workspacePorts:probePage',
    async (_event, rawArgs?: unknown): Promise<WorkspacePortPageProbeResult> => {
      const args = parseProbePageRequest(rawArgs)
      return args ? probeWorkspacePortPage(args) : { kind: 'not-page' }
    }
  )
}

export function registerWorkspacePortHandlers(
  store: Store,
  options: WorkspacePortHandlersOptions = {}
): void {
  const advertisedUrlEvents = options.advertisedUrlEvents ?? advertisedUrlWatcher
  const getWindows = options.getWindows ?? (() => BrowserWindow.getAllWindows())

  unsubscribeAdvertisedUrlChanges?.()
  unsubscribeAdvertisedUrlChanges = advertisedUrlEvents.onDidChange((event) => {
    if ('worktreeId' in event && !hasStoreWorkspacePortProbe(store, event.worktreeId)) {
      return
    }
    broadcastWorkspacePortAdvertisedUrlChanged(getWindows, event)
  })

  ipcMain.removeHandler('workspacePorts:scan')
  ipcMain.removeHandler('workspacePorts:kill')
  ipcMain.removeHandler('workspacePorts:probePage')
  registerWorkspacePortIpcHandlers(store)
}

function broadcastWorkspacePortAdvertisedUrlChanged(
  getWindows: () => BrowserWindow[],
  event: WorkspacePortAdvertisedUrlChangedEvent
): void {
  for (const window of getWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    const webContents = window.webContents
    if (webContents.isDestroyed()) {
      continue
    }
    webContents.send('workspacePorts:advertised-url-changed', event)
  }
}

function parseScanRequest(value: unknown): WorkspacePortScanRequest | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const repoId = 'repoId' in value ? value.repoId : undefined
  return {
    ...(typeof repoId === 'string' && repoId.length > 0 ? { repoId } : {}),
    background: 'background' in value && value.background === true,
    fresh: 'fresh' in value && value.fresh === true
  }
}

function parseKillRequest(value: unknown): WorkspacePortKillRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const args = value as { repoId?: unknown; pid?: unknown; port?: unknown }
  if (!Number.isSafeInteger(args.pid) || !Number.isSafeInteger(args.port)) {
    return null
  }
  const pid = args.pid as number
  const port = args.port as number
  return {
    ...(typeof args.repoId === 'string' && args.repoId.length > 0 ? { repoId: args.repoId } : {}),
    pid,
    port
  }
}

function parseProbePageRequest(value: unknown): WorkspacePortPageProbeRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const host = 'host' in value ? value.host : undefined
  const port = 'port' in value ? value.port : undefined
  if (typeof host !== 'string' || typeof port !== 'number' || !Number.isSafeInteger(port)) {
    return null
  }
  const protocol = 'protocol' in value && value.protocol === 'https' ? 'https' : 'http'
  const rawPid = 'expectedPid' in value ? value.expectedPid : undefined
  const expectedPid =
    typeof rawPid === 'number' && Number.isSafeInteger(rawPid) && rawPid > 0 ? rawPid : undefined
  const rawSocketId = 'expectedSocketId' in value ? value.expectedSocketId : undefined
  const expectedSocketId =
    typeof rawSocketId === 'string' && rawSocketId.length > 0 && rawSocketId.length <= 64
      ? rawSocketId
      : undefined
  return {
    host,
    port,
    protocol,
    ...(expectedPid !== undefined ? { expectedPid } : {}),
    ...(expectedSocketId !== undefined ? { expectedSocketId } : {})
  }
}
