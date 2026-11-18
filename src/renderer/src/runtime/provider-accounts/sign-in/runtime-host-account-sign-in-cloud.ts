// Orca Cloud: signing an agent in on a host right before it starts there, and waiting for that
// run to end. Built on the host sign-in client; kept apart so that client stays upstream's shape.
import type {
  HostAccountSignInProvider,
  HostAccountSignInStatus
} from '../../../../../shared/agent-accounts/host-account-sign-in-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hostAccountSignInRun, runHostAccountSignIn } from './runtime-host-account-sign-in-client'

type EnvironmentTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>

/** Signs `provider` in on `owner` for an agent about to start there; `callback` uses the browser
 *  sign-in whose localhost redirect this client forwards (hosts with the callback capability only). */
export function signInAgentOnHost(
  owner: EnvironmentTarget,
  provider: HostAccountSignInProvider,
  options: { callback: boolean }
): Promise<HostAccountSignInStatus> {
  return runHostAccountSignIn(owner, provider, undefined, options)
}

/** Resolves once this client's run for `provider` on `owner` has ended, however it ended. */
export async function hostAccountSignInEnded(
  owner: RuntimeClientTarget,
  provider: HostAccountSignInProvider
): Promise<void> {
  if (owner.kind === 'environment') {
    await hostAccountSignInRun(owner, provider)?.catch(() => {})
  }
}
