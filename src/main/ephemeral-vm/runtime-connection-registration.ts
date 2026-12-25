import { randomUUID } from 'node:crypto'
import { getEphemeralVmRecipeResultConnection } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { writeEphemeralVmRuntimeStatus } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import {
  requireEphemeralVmRecipeResult,
  type EphemeralVmRuntimeRecord
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { redactRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { addEnvironmentFromPairingCode } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeOwnedSshTargetId } from '../ssh/targets/ssh-target-runtime-ownership'
import { runEphemeralVmWorkspaceLifecycle } from './runtime-cleanup-control'
import { finishEphemeralVmConnection } from './runtime-provisioning-persistence'
import { connectRuntimeOwnedSshTarget } from './runtime-ssh'

export async function registerProvisionedVmConnection(input: {
  userDataPath: string
  runtime: EphemeralVmRuntimeRecord
  repoName: string
  signal?: AbortSignal
}) {
  const { userDataPath, runtime, repoName, signal } = input
  const runtimeId = runtime.id
  const connection = getEphemeralVmRecipeResultConnection(
    requireEphemeralVmRecipeResult(runtime).recipeResult
  )
  const workspaceId = runtime.workspaceId ?? null
  return runEphemeralVmWorkspaceLifecycle({ userDataPath, runtimeId }, () =>
    finishEphemeralVmConnection(userDataPath, runtimeId, async () => {
      signal?.throwIfAborted()
      // The pending row owns the connection even if Orca quits before registration returns.
      const reserved =
        connection.type === 'ssh'
          ? { sshTargetId: getRuntimeOwnedSshTargetId(runtimeId) }
          : { runtimeEnvironmentId: randomUUID() }
      await writeEphemeralVmRuntimeStatus(
        userDataPath,
        runtimeId,
        { status: 'provisioning', ...reserved },
        { status: 'running', workspaceId }
      )
      signal?.throwIfAborted()
      if (connection.type === 'ssh') {
        const ssh = await connectRuntimeOwnedSshTarget({ runtimeId, connection, signal })
        signal?.throwIfAborted()
        const saved = await writeEphemeralVmRuntimeStatus(
          userDataPath,
          runtimeId,
          { status: 'running', runtimeEnvironmentId: ssh.environmentId },
          { status: 'provisioning', workspaceId }
        )
        return {
          connectionType: 'ssh' as const,
          sshTargetId: ssh.targetId,
          environmentId: ssh.environmentId,
          runtime: requireEphemeralVmRecipeResult(saved)
        }
      }
      const environment = await addEnvironmentFromPairingCode(userDataPath, {
        name: `${repoName} VM ${runtimeId.slice(-8)}`,
        pairingCode: connection.pairingCode,
        source: 'ephemeral-vm',
        reservedEnvironmentId: reserved.runtimeEnvironmentId
      })
      signal?.throwIfAborted()
      const saved = await writeEphemeralVmRuntimeStatus(
        userDataPath,
        runtimeId,
        { status: 'running' },
        { status: 'provisioning', workspaceId }
      )
      return {
        connectionType: 'orca-server' as const,
        environment: redactRuntimeEnvironment(environment),
        runtime: requireEphemeralVmRecipeResult(saved)
      }
    })
  )
}
