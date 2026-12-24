import {
  managedPolicyDisablesRemoteAccess,
  type OrcaManagedPolicy,
  type OrcaManagedPolicyLoadState
} from '../../../shared/orca-profiles/orca-managed-policy'
import { setRemoteAccessDisabledByPolicy } from '../../../shared/remote-runtime/remote-access-policy'
import { ORCAD_DESKTOP_REMOTE_ACCESS_DISABLED_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { loadManagedPolicy } from './managed-policy-reader'

let currentState: OrcaManagedPolicyLoadState = { status: 'none' }
let initialized = false

function setState(next: OrcaManagedPolicyLoadState): void {
  currentState = next
  // The desktop's marker only ever adds the restriction to what this machine's own policy says.
  setRemoteAccessDisabledByPolicy(
    managedPolicyDisablesRemoteAccess(next) ||
      process.env[ORCAD_DESKTOP_REMOTE_ACCESS_DISABLED_ENV] === '1'
  )
}

export async function initializeManagedPolicy(
  options?: Parameters<typeof loadManagedPolicy>[0]
): Promise<OrcaManagedPolicyLoadState> {
  setState(await loadManagedPolicy(options))
  initialized = true
  if (currentState.status === 'invalid') {
    console.warn(
      `[orca-managed-policy] Managed policy from ${currentState.source} is invalid; failing closed: ${currentState.error}`
    )
  }
  return currentState
}

export function getManagedPolicyState(): OrcaManagedPolicyLoadState {
  return currentState
}

export function getActiveManagedPolicy(): OrcaManagedPolicy | undefined {
  return currentState.status === 'active' ? currentState.policy : undefined
}

/** True whenever an OS managed policy is present (active OR malformed/fail-closed). */
export function isDeviceManaged(): boolean {
  return currentState.status !== 'none'
}

/**
 * True only when the policy forces sign-in: an active requireSignIn policy, or any
 * malformed policy (fail closed). A telemetry-only policy keeps local profiles usable.
 */
export function isSignInRequiredByManagedPolicy(): boolean {
  return (
    currentState.status === 'invalid' ||
    (currentState.status === 'active' && currentState.policy.requireSignIn)
  )
}

export function isManagedPolicyInitialized(): boolean {
  return initialized
}

export function setManagedPolicyStateForTests(state: OrcaManagedPolicyLoadState): void {
  setState(state)
  initialized = true
}

export function resetManagedPolicyStateForTests(): void {
  setState({ status: 'none' })
  initialized = false
}
