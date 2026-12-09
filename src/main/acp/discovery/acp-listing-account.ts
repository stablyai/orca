import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { enterAcpListingGate } from './acp-listing-launch-gate'

/** An account a listing must not run on: its agent would otherwise sign in some other way. */
export class AcpListingRefused extends Error {}

/** A listing reads the account files a chat start writes, for the method saved now (right after a
 *  switch, before any chat). Files that can't be prepared never fail the listing: the server lists
 *  from what it has, as before. Only an account that refuses the listing, or a listing that went
 *  stale, stops here. */
export async function prepareAcpListingAccount(
  spec: Pick<AcpLaunchSpec, 'account' | 'launchAccount'>,
  env: Readonly<Record<string, string>>,
  antigravityChatAuth: AntigravityChatAuthConfig | undefined,
  assertCurrent: () => void,
  envToDelete?: readonly string[]
): Promise<void> {
  // Saved accounts in one home (agy's): a listing reads the selected account's models too.
  if (!antigravityChatAuth && !spec.launchAccount) {
    return
  }
  await spec.account
    .prepare?.(env, antigravityChatAuth, assertCurrent, 'listing', envToDelete)
    .catch((error: unknown) => {
      if (error instanceof AcpListingRefused) {
        throw error
      }
      console.warn('[acp-listing] account files not prepared for a model listing:', error)
    })
  assertCurrent()
}

/** Enters the agent's launch gate, then prepares the account as a listing does. A sign-in switch
 *  that starts meanwhile aborts the returned signal and fails `check`, so nothing spawns after it;
 *  the caller leaves the gate once its process is done. */
export async function enterAcpListingAccount(
  launch: {
    spec: Pick<AcpLaunchSpec, 'account' | 'launchGate' | 'launchAccount'>
    env: Readonly<Record<string, string>>
    envToDelete?: readonly string[]
    antigravityChatAuth?: AntigravityChatAuthConfig
  },
  signal: AbortSignal,
  check: () => void,
  accountHome: AgentSessionAccountHome
) {
  const gate = await enterAcpListingGate(launch.spec.launchGate, signal, accountHome)
  const gated = gate.signal ?? signal
  const current = () => {
    gated.throwIfAborted()
    check()
  }
  try {
    await prepareAcpListingAccount(
      launch.spec,
      launch.env,
      launch.antigravityChatAuth,
      current,
      launch.envToDelete
    )
    current()
  } catch (error) {
    gate.leave()
    throw error
  }
  return { ...gate, signal: gated }
}
