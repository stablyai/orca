import type {
  OrcaManagedPolicy,
  OrcaManagedPolicyLoadState
} from '../../../shared/orca-profiles/orca-managed-policy'
import {
  currentManagedPolicy as currentState,
  installManagedPolicy
} from '../../../shared/orca-profiles/managed-device-policy'
import { loadManagedPolicy } from './managed-policy-reader'

let initialization: Promise<OrcaManagedPolicyLoadState> | undefined

export async function initializeManagedPolicy(
  options?: Parameters<typeof loadManagedPolicy>[0]
): Promise<OrcaManagedPolicyLoadState> {
  initialization ??= loadManagedPolicy(options).then((state) => {
    installManagedPolicy(state)
    if (state.status === 'invalid') {
      console.warn(
        `[orca-managed-policy] Managed policy from ${state.source} is invalid; failing closed: ${state.error}`
      )
    }
    return state
  })
  return initialization
}

export function getManagedPolicyState(): OrcaManagedPolicyLoadState {
  return currentState
}

export function getActiveManagedPolicy(): OrcaManagedPolicy | undefined {
  return currentState.status === 'active' ? currentState.policy : undefined
}

/** False for a valid dictionary with no effective restrictions. */
export function isDeviceManaged(): boolean {
  return currentState.status !== 'none'
}

/**
 * True only when the policy forces sign-in: an active requireSignIn policy, or any
 * malformed policy (fail closed). Feature restrictions keep local profiles usable.
 */
export function isSignInRequiredByManagedPolicy(): boolean {
  return (
    currentState.status === 'invalid' ||
    (currentState.status === 'active' && currentState.policy.requireSignIn)
  )
}

export function setManagedPolicyStateForTests(state: OrcaManagedPolicyLoadState): void {
  installManagedPolicy(state)
  initialization = Promise.resolve(state)
}

export function resetManagedPolicyStateForTests(): void {
  installManagedPolicy({ status: 'none' })
  initialization = undefined
}
