import { getSshConnectionStore } from '../ipc/ssh/ssh'
import { connectRegisteredSshTarget } from '../ssh/targets/ssh-target-registry'
import {
  disconnectRegisteredSshTarget,
  removeRegisteredSshTarget
} from '../ipc/ssh/ssh-session-teardown'
import type { EphemeralVmRecipeConnection } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'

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
  const store = getSshConnectionStore()
  if (!store) {
    throw new Error('SSH handlers are not registered.')
  }
  return store.upsertRuntimeOwnedTarget(args.runtimeId, args.connection.target)
}

export async function connectRuntimeOwnedSshTarget(args: {
  runtimeId: string
  connection: Extract<EphemeralVmRecipeConnection, { type: 'ssh' }>
  signal?: AbortSignal
}): Promise<RuntimeOwnedSshConnectionResult> {
  args.signal?.throwIfAborted()
  const store = getSshConnectionStore()
  if (!store) {
    throw new Error('SSH handlers are not registered.')
  }
  const target = store.upsertRuntimeOwnedTarget(args.runtimeId, args.connection.target)
  let environmentId: string
  try {
    const state = await waitForPromiseWithSignal(connectRegisteredSshTarget(target.id), args.signal)
    if (state.status !== 'connected') {
      throw new Error(state.error || `SSH target did not connect: ${state.status}`)
    }
    if (state.managedServer?.kind !== 'managed') {
      throw new SshHostNotServedError(target.id)
    }
    environmentId = state.managedServer.environmentId
  } catch (error) {
    // Upsert persisted the target; remove it on failure to avoid orphaning it.
    await removeRuntimeOwnedSshTarget(target.id).catch(() => undefined)
    throw error
  }
  return { targetId: target.id, target, environmentId }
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
