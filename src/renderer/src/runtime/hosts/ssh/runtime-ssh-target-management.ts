import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY,
  type SshEditableTarget,
  type SshEditableTargetAddResult,
  type SshEditableTargetInput
} from '../../../../../shared/remote-runtime/ssh/ssh-target-management'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'

/** The paired server predates server SSH management; the caller shows "update the server". */
export class RuntimeSshTargetManagementUnsupportedError extends Error {
  constructor() {
    super('Update this Orca server to manage its SSH hosts from here.')
    this.name = 'RuntimeSshTargetManagementUnsupportedError'
  }
}

export function runtimeSupportsSshTargetManagement(environmentId: string): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(
    environmentId,
    SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY
  )
}

// Check every call; old-server refusal never permits local fallback because client SSH hosts are another machine’s.
async function callSshTargetManagement<Method extends TypedReplyMethod>(
  environmentId: string,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number]>
): Promise<RpcResultByMethod[Method]>
async function callSshTargetManagement<T>(
  environmentId: string,
  method: RpcMethodName,
  params?: unknown,
  timeoutMs?: number
): Promise<T> {
  if (!(await runtimeSupportsSshTargetManagement(environmentId))) {
    throw new RuntimeSshTargetManagementUnsupportedError()
  }
  return callRuntimeRpc<T>(
    { kind: 'environment', environmentId },
    method,
    params,
    timeoutMs === undefined ? {} : { timeoutMs }
  )
}

export async function listRuntimeEditableSshTargets(
  environmentId: string
): Promise<SshEditableTarget[]> {
  const result = await callSshTargetManagement(environmentId, 'ssh.listEditableTargets')
  return result.targets
}

export function addRuntimeSshTarget(
  environmentId: string,
  target: SshEditableTargetInput
): Promise<SshEditableTargetAddResult> {
  return callSshTargetManagement(environmentId, 'ssh.addTarget', { target })
}

/** Shares one of the server's SSH hosts with every desktop and browser paired to it. */
export async function shareRuntimeSshTarget(
  environmentId: string,
  targetId: string
): Promise<void> {
  const saved = (await listRuntimeEditableSshTargets(environmentId)).find(
    (target) => target.id === targetId
  )
  if (!saved) {
    throw new Error('This host was already removed.')
  }
  // An update replaces every editable field, so the saved ones go back with it; the host refuses
  // any other field.
  const {
    id: _id,
    generation: _generation,
    connected: _connected,
    connectionStatus: _connectionStatus,
    remotePlatform: _remotePlatform,
    managedServer: _managedServer,
    source: _source,
    ...editable
  } = saved
  await callSshTargetManagement(environmentId, 'ssh.updateTarget', {
    targetId,
    target: { ...editable, relayToPairedClients: true }
  })
}

export type RuntimeSshDirectoryListing = RpcResultByMethod['ssh.browseDir']

export function browseRuntimeSshDirectory(
  environmentId: string,
  targetId: string,
  dirPath: string
): Promise<RuntimeSshDirectoryListing> {
  // Why 20s: the server bounds its own SSH listing at 15s.
  return callSshTargetManagement(environmentId, 'ssh.browseDir', { targetId, dirPath }, 20_000)
}

export async function addRuntimeSshRepo(
  environmentId: string,
  args: { connectionId: string; remotePath: string; displayName?: string; kind?: 'git' | 'folder' }
): Promise<Repo> {
  const result = await callSshTargetManagement(environmentId, 'repo.addRemote', args)
  return result.repo
}
