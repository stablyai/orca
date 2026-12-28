import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import type { HostRoute } from '@/runtime/rpc/targets/runtime-client-target'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type {
  WorkspacePort,
  WorkspacePortHostScanResult,
  WorkspacePortKillResult,
  WorkspacePortPageProbeRequest,
  WorkspacePortPageProbeResult,
  WorkspacePortScanResult
} from '../../../../shared/workspace/ports/workspace-ports'
import { normalizeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WORKSPACE_PORTS_HOST_SCOPED_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { hostCopyCodedText } from '@/lib/host-copy/host-copy-text'
import { isRecord } from '#shared/validation/record'

// Why: call-time so the reason follows the UI language instead of the module's first evaluation.
const workspacePortsServerSshUpdateReason = (): string =>
  translate(
    'auto.lib.workspacePortScan.serverSshUpdateRequired',
    'Update the server to see ports on its SSH hosts.'
  )
const workspacePortManagementUnsupportedReason = (): string =>
  translate(
    'auto.lib.workspacePorts.managementUnsupported',
    'The connected runtime does not support workspace port management yet.'
  )
const WORKSPACE_PORT_RPC_TIMEOUT_MS = 15_000

const WORKSPACE_PORT_PLATFORMS = new Set<NodeJS.Platform | 'unknown'>([
  'aix',
  'android',
  'cygwin',
  'darwin',
  'freebsd',
  'haiku',
  'linux',
  'netbsd',
  'openbsd',
  'sunos',
  'unknown',
  'win32'
])
const WORKSPACE_PORT_PROTOCOLS = new Set<WorkspacePort['protocol']>(['http', 'https', 'unknown'])

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value))
}

function isWorkspacePortOwner(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value.worktreeId === 'string' &&
    typeof value.repoId === 'string' &&
    typeof value.displayName === 'string' &&
    typeof value.path === 'string' &&
    (value.confidence === 'cwd' || value.confidence === 'command' || value.confidence === 'none')
  )
}

function isWorkspacePort(value: unknown): value is WorkspacePort {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.bindHost !== 'string' ||
    typeof value.connectHost !== 'string' ||
    typeof value.port !== 'number' ||
    !Number.isFinite(value.port) ||
    !isOptionalFiniteNumber(value.pid) ||
    !isOptionalString(value.socketId) ||
    !isOptionalString(value.processName) ||
    !WORKSPACE_PORT_PROTOCOLS.has(value.protocol as WorkspacePort['protocol'])
  ) {
    return false
  }
  if (value.kind === 'workspace') {
    return isWorkspacePortOwner(value.owner) && isOptionalString(value.advertisedUrl)
  }
  return value.kind === 'container' || value.kind === 'external'
}

function requireWorkspacePortScanResult(value: unknown): WorkspacePortScanResult {
  if (
    !isRecord(value) ||
    !Array.isArray(value.ports) ||
    !value.ports.every(isWorkspacePort) ||
    !WORKSPACE_PORT_PLATFORMS.has(value.platform as NodeJS.Platform | 'unknown') ||
    typeof value.scannedAt !== 'number' ||
    !Number.isFinite(value.scannedAt) ||
    (value.skipped !== undefined && typeof value.skipped !== 'boolean') ||
    ('unavailableReason' in value &&
      value.unavailableReason !== undefined &&
      typeof value.unavailableReason !== 'string')
  ) {
    throw new Error('Workspace port scan returned an invalid response.')
  }
  return value as unknown as WorkspacePortScanResult
}

export type WorkspacePortScanMode = 'manual' | 'visible' | 'poll'

export async function runWorkspacePortScanForTarget(
  target: RuntimeClientTarget,
  repoId?: string,
  mode: WorkspacePortScanMode = 'manual',
  fresh = false
): Promise<WorkspacePortScanResult> {
  const params = {
    ...(repoId ? { repoId } : {}),
    ...(mode === 'poll' ? { background: true } : {})
  }
  if (target.kind === 'local') {
    return requireWorkspacePortScanResult(
      await window.api.workspacePorts.scan(fresh ? { ...params, fresh } : params)
    )
  }
  try {
    const result = await callRuntimeRpc<WorkspacePortScanResult>(
      target,
      'workspacePorts.scan',
      params,
      // A visible panel needs listeners, but a periodic refresh must never wake an idle host.
      { timeoutMs: WORKSPACE_PORT_RPC_TIMEOUT_MS, background: mode !== 'manual' }
    )
    return requireWorkspacePortScanResult(result)
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return {
        platform: 'unknown',
        scannedAt: Date.now(),
        ports: [],
        unavailableReason: workspacePortManagementUnsupportedReason(),
        requestFailed: true
      }
    }
    throw error
  }
}

/** An SSH host scanned by the endpoint that owns it, addressed as the panel resolved it. */
export type HostScopedPortHost = {
  route: HostRoute
  executionHostId: string
  worktreeId: string
}

function unavailableHostScan(executionHostId: string, reason: string): WorkspacePortHostScanResult {
  return {
    executionHostId,
    platform: 'unknown',
    scannedAt: Date.now(),
    ports: [],
    unavailableReason: reason
  }
}

function isMethodNotFound(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
}

/** Ask the owning endpoint for this execution host; older servers scan only themselves and would falsely report server ports for SSH workspaces. */
export async function scanWorkspacePortsOnExecutionHost(
  host: HostScopedPortHost,
  options: { background?: boolean } = {}
): Promise<WorkspacePortHostScanResult> {
  const { target } = host.route
  if (
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      WORKSPACE_PORTS_HOST_SCOPED_RUNTIME_CAPABILITY
    ))
  ) {
    return unavailableHostScan(host.executionHostId, workspacePortsServerSshUpdateReason())
  }
  let response: unknown
  try {
    response = await callHostRoute(
      host.route,
      'workspacePorts.scanHost',
      { worktree: toRuntimeWorktreeSelector(host.worktreeId) },
      { timeoutMs: WORKSPACE_PORT_RPC_TIMEOUT_MS, background: options.background }
    )
  } catch (error) {
    if (isMethodNotFound(error)) {
      return unavailableHostScan(host.executionHostId, workspacePortsServerSshUpdateReason())
    }
    throw error
  }
  const scan = requireWorkspacePortScanResult(response)
  const scannedHostId = isRecord(response) ? response.executionHostId : undefined
  const expected = normalizeExecutionHostId(host.executionHostId)
  // Why: rows belong to one host; a server that resolved the workspace elsewhere must not fill them.
  if (typeof scannedHostId !== 'string' || normalizeExecutionHostId(scannedHostId) !== expected) {
    return unavailableHostScan(
      host.executionHostId,
      translate(
        'auto.lib.workspacePortScan.hostMismatch',
        'The server scanned a different host than this workspace runs on.'
      )
    )
  }
  return { ...scan, executionHostId: scannedHostId }
}

/** A host's refusal to stop a port, in the UI language; OS errors and unknown codes stay as sent. */
function localizeWorkspacePortKillResult(result: WorkspacePortKillResult): WorkspacePortKillResult {
  return result.ok
    ? result
    : { ...result, reason: hostCopyCodedText(result.reasonCode, result.reason) }
}

/** Stops a workspace-owned process on this desktop or a paired runtime. */
export async function requestWorkspacePortKill(
  target: RuntimeClientTarget,
  args: { repoId: string; pid: number; port: number }
): Promise<WorkspacePortKillResult> {
  if (target.kind === 'local') {
    return localizeWorkspacePortKillResult(await window.api.workspacePorts.kill(args))
  }
  try {
    return localizeWorkspacePortKillResult(
      await callRuntimeRpc<WorkspacePortKillResult>(target, 'workspacePorts.kill', args, {
        timeoutMs: WORKSPACE_PORT_RPC_TIMEOUT_MS
      })
    )
  } catch (error) {
    if (isMethodNotFound(error)) {
      return { ok: false, reason: workspacePortManagementUnsupportedReason() }
    }
    throw error
  }
}

/** Stops a row on the host it was scanned on; the server refuses when the workspace moved. */
export async function killWorkspacePortOnExecutionHost(
  host: HostScopedPortHost,
  row: { scannedHostId: string; pid: number; port: number }
): Promise<WorkspacePortKillResult> {
  try {
    return localizeWorkspacePortKillResult(
      await callHostRoute<WorkspacePortKillResult>(
        host.route,
        'workspacePorts.killHost',
        {
          worktree: toRuntimeWorktreeSelector(host.worktreeId),
          executionHostId: row.scannedHostId,
          pid: row.pid,
          port: row.port
        },
        { timeoutMs: WORKSPACE_PORT_RPC_TIMEOUT_MS }
      )
    )
  } catch (error) {
    if (isMethodNotFound(error)) {
      return { ok: false, reason: workspacePortsServerSshUpdateReason() }
    }
    throw error
  }
}

/** Probe web support on the port’s host; null means older host capability, so callers retain scan-only fallback. */
export async function probeWorkspacePortPageForTarget(
  target: RuntimeClientTarget,
  request: WorkspacePortPageProbeRequest
): Promise<WorkspacePortPageProbeResult | null> {
  if (target.kind === 'local') {
    return window.api.workspacePorts.probePage(request)
  }
  try {
    return await callRuntimeRpc<WorkspacePortPageProbeResult>(
      target,
      'workspacePorts.probePage',
      request,
      { timeoutMs: WORKSPACE_PORT_RPC_TIMEOUT_MS }
    )
  } catch (error) {
    if (isMethodNotFound(error)) {
      return null
    }
    throw error
  }
}
