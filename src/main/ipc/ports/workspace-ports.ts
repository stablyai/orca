import type { Store } from '../../persistence/loading-store/store'
import type {
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortScanRequest,
  WorkspacePortScanResult
} from '../../../shared/workspace/ports/workspace-ports'
import {
  getCachedStoreWorkspacePortProbes,
  killWorkspacePort,
  scanWorkspacePortProbes
} from '../../ports/workspace-port-ownership'
import { skippedWorkspacePortScan } from '../../ports/local-workspace-port-scanner'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'

export function registerWorkspacePortIpcHandlers(store: Store, ipc: IpcHandleRegistrar): void {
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
