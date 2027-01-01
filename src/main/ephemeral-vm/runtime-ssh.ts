import {
  connectRegisteredSshTarget,
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../ssh/targets/ssh-target-registry'
import { ensureSshStarted } from '../ssh/application/ssh-application-context'
import {
  closeRestartedHostSession,
  disconnectRegisteredSshTarget,
  removeRegisteredSshTarget
} from '../ssh/application/ssh-session-teardown'
import type { EphemeralVmRecipeConnection } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getRuntimeOwnedSshTargetId } from '../ssh/targets/ssh-target-runtime-ownership'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'

export type RuntimeOwnedSshConnectionResult = {
  targetId: string
  target: SshTarget
  environmentId: string
}

/** Saves the recipe's current SSH address for its VM without dialing it, so a later explicit
 *  Connect reaches the VM where it now is. */
export function refreshRuntimeOwnedSshTarget(args: {
  runtimeId: string
  connection: Extract<EphemeralVmRecipeConnection, { type: 'ssh' }>
}): SshTarget {
  const store = getSshTargetRegistryStore()
  if (!store) {
    throw new Error('SSH handlers are not registered.')
  }
  return store.upsertRuntimeOwnedTarget(args.runtimeId, args.connection.target)
}

export async function connectRuntimeOwnedSshTarget(args: {
  runtimeId: string
  connection: Extract<EphemeralVmRecipeConnection, { type: 'ssh' }>
}): Promise<RuntimeOwnedSshConnectionResult> {
  await ensureSshStarted()
  const store = getSshTargetRegistryStore()
  if (!store) {
    throw new Error('SSH handlers are not registered.')
  }
  const existing = store.getTarget(getRuntimeOwnedSshTargetId(args.runtimeId))
  const target = store.upsertRuntimeOwnedTarget(args.runtimeId, args.connection.target)
  let environmentId: string
  try {
    const state = await connectRegisteredSshTarget(target.id)
    if (state.status !== 'connected') {
      throw new Error(state.error || `SSH target did not connect: ${state.status}`)
    }
    if (state.managedServer?.kind !== 'managed') {
      throw new SshHostNotServedError(target.id)
    }
    environmentId = state.managedServer.environmentId
  } catch (error) {
    // The VM's saved server still depends on the existing target and its generation.
    if (!existing) {
      await removeRuntimeOwnedSshTarget(target.id).catch(() => undefined)
    }
    throw error
  }
  return { targetId: target.id, target, environmentId }
}

/** Call before restarting the VM; the returned close spares a session dialed since then. */
export function captureRuntimeOwnedSshSession(runtimeId: string): () => Promise<void> {
  const targetId = getRuntimeOwnedSshTargetId(runtimeId)
  const session = getSshConnectionManager()?.getConnection(targetId)
  const generation = session?.getConnectGeneration()
  return async () => {
    if (
      session?.getState().status === 'connected' &&
      session.getConnectGeneration() === generation &&
      getSshConnectionManager()?.getConnection(targetId) === session
    ) {
      await closeRestartedHostSession(targetId, session)
    }
  }
}

export async function disconnectRuntimeOwnedSshTarget(targetId: string | undefined): Promise<void> {
  if (!targetId) {
    return
  }
  await disconnectRegisteredSshTarget(targetId)
}

export async function removeRuntimeOwnedSshTarget(targetId: string | undefined): Promise<void> {
  if (!targetId) {
    return
  }
  await removeRegisteredSshTarget(targetId)
}
