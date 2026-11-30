import { parentPort } from 'node:worker_threads'
import type { WorkspacePortProbe } from '../../shared/workspace/ports/workspace-ports'
import {
  noteWslDistroMayHaveStopped,
  noteWslDistroWoken
} from '../wsl/discovery/wsl-background-distro-gate'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import {
  attributePortsToWorkspaces,
  resolveWorkspacePortProbes
} from './local-workspace-port-attribution'
import {
  killActivePortScanCommands,
  runPortScanCommandInProcess
} from './port-scan-command-execution'
import {
  PortScanCommandTimeoutError,
  type AttributedWorkspacePortRecord,
  type PortScanCommandRequest,
  type PortScanCommandResponse,
  type PortScanWorkerIncomingMessage,
  type PortScanWorkerResponse,
  type WorkspacePortScanWorkerRequest,
  type WorkspacePortScanWorkerResponse
} from './port-scan-command-protocol'

installWorkerSendLedger('orca-port-scan')

// Worker-only, Electron-free imports keep platform scans, realpath and attribution off main (#11161).

if (!parentPort) {
  throw new Error('Port scan command worker must run with a parent port.')
}
const port = parentPort

process.once('exit', killActivePortScanCommands)

let cachedProbesVersion = -1
let cachedProbes: WorkspacePortProbe[] | null = null
let lastSentSignature: string | null = null

function attributedPortsSignature(
  probesVersion: number,
  canReconcile: boolean,
  ports: readonly AttributedWorkspacePortRecord[]
): string {
  return JSON.stringify([probesVersion, canReconcile, ports])
}

async function handleCommandRequest(
  request: PortScanCommandRequest
): Promise<PortScanCommandResponse> {
  try {
    const { stdout, spawnMs } = await runPortScanCommandInProcess(
      request.command,
      request.args,
      request.darwinOperation,
      request.linuxSocketInodes
    )
    return { type: 'command', id: request.id, ok: true, stdout, spawnMs }
  } catch (err) {
    return {
      type: 'command',
      id: request.id,
      ok: false,
      timedOut: err instanceof PortScanCommandTimeoutError,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function handleScanRequest(
  request: WorkspacePortScanWorkerRequest
): Promise<WorkspacePortScanWorkerResponse> {
  if (request.worktrees !== undefined) {
    cachedProbes = request.worktrees
    cachedProbesVersion = request.probesVersion
    lastSentSignature = null
  } else if (cachedProbes === null || cachedProbesVersion !== request.probesVersion) {
    return {
      type: 'scan',
      id: request.id,
      ok: false,
      needsProbes: true,
      timedOut: false,
      error: 'Workspace probes must be synced before scanning.'
    }
  }

  try {
    const { ports: rawPorts, metadataAvailable } = await scanPlatformListeningPorts(
      { requireMetadata: request.requireMetadata },
      runPortScanCommandInProcess
    )
    const { probes: normalizedWorktrees, complete } = await resolveWorkspacePortProbes(
      cachedProbes,
      request.requireMetadata
    )
    const attributedPorts = attributePortsToWorkspaces(rawPorts, normalizedWorktrees)
    const canReconcile = metadataAvailable && complete
    const scannedAt = Date.now()
    const signature = attributedPortsSignature(cachedProbesVersion, canReconcile, attributedPorts)
    if (!request.requireMetadata && !request.forceFull && lastSentSignature === signature) {
      return {
        type: 'scan',
        id: request.id,
        ok: true,
        unchanged: true,
        platform: process.platform,
        scannedAt,
        canReconcile
      }
    }
    lastSentSignature = signature
    return {
      type: 'scan',
      id: request.id,
      ok: true,
      unchanged: false,
      platform: process.platform,
      scannedAt,
      canReconcile,
      ports: attributedPorts
    }
  } catch (err) {
    return {
      type: 'scan',
      id: request.id,
      ok: false,
      timedOut: err instanceof PortScanCommandTimeoutError,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

port.on('message', (message: PortScanWorkerIncomingMessage) => {
  if (message.type === 'wslDistroNote') {
    if (message.kind === 'stopped') {
      noteWslDistroMayHaveStopped(message.distro)
    } else {
      noteWslDistroWoken(message.distro)
    }
    return
  }

  const work: Promise<PortScanWorkerResponse> =
    message.type === 'scan' ? handleScanRequest(message) : handleCommandRequest(message)

  void work.then((response) => {
    try {
      port.postMessage(response)
    } catch {
      // Clone failure must reply promptly rather than strand the client until its deadline.
      port.postMessage({
        type: message.type === 'scan' ? 'scan' : 'command',
        id: message.id,
        ok: false,
        timedOut: false,
        error: 'Port scan result could not be serialized.'
      })
    }
  })
})
