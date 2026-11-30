import { BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from '../../ports/advertised-url-watcher'
import type {
  WorkspacePortAdvertisedUrlChangedEvent,
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortPageProbeRequest,
  WorkspacePortPageProbeResult,
  WorkspacePortProbe,
  WorkspacePortScanRequest,
  WorkspacePortScanResult
} from '../../../shared/workspace/ports/workspace-ports'
import { sameWorktreeProbes } from '../../ports/port-scan-command-client'
import {
  getStoreWorkspacePortProbes,
  killWorkspacePort,
  scanWorkspacePortProbes
} from '../../ports/workspace-port-ownership'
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
  const inFlightScans: {
    repoId: string | undefined
    worktrees: WorkspacePortProbe[]
    promise: Promise<WorkspacePortScanResult>
  }[] = []

  ipc.handle(
    'workspacePorts:scan',
    (_event, rawArgs?: unknown): Promise<WorkspacePortScanResult> => {
      const args = parseScanRequest(rawArgs)
      const worktrees = getStoreWorkspacePortProbes(store, args?.repoId)
      const existing = inFlightScans.find(
        (entry) => entry.repoId === args?.repoId && sameWorktreeProbes(entry.worktrees, worktrees)
      )
      if (existing) {
        return existing.promise
      }

      const entry: {
        repoId: string | undefined
        worktrees: WorkspacePortProbe[]
        promise: Promise<WorkspacePortScanResult>
      } = {
        repoId: args?.repoId,
        worktrees,
        promise: Promise.resolve({ platform: process.platform, scannedAt: 0, ports: [] })
      }
      entry.promise = scanWorkspacePortProbes(worktrees).finally(() => {
        const index = inFlightScans.indexOf(entry)
        if (index !== -1) {
          inFlightScans.splice(index, 1)
        }
      })
      inFlightScans.push(entry)
      return entry.promise
    }
  )

  ipc.handle(
    'workspacePorts:kill',
    async (_event, rawArgs?: unknown): Promise<WorkspacePortKillResult> => {
      const args = parseKillRequest(rawArgs)
      if (!args) {
        return { ok: false, reason: 'Invalid process or port.' }
      }
      const worktrees = getStoreWorkspacePortProbes(store, args.repoId)
      return killWorkspacePort(worktrees, args)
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
    const localWorktrees = getStoreWorkspacePortProbes(store)
    if (!localWorktrees.some((worktree) => worktree.id === event.worktreeId)) {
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
  const repoId = (value as { repoId?: unknown }).repoId
  return typeof repoId === 'string' && repoId.length > 0 ? { repoId } : undefined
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
  return { host, port, protocol }
}
