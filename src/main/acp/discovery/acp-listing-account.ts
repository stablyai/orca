import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentModelCatalogLookup } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentResolutionOperation } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpLaunchInvocation, AcpLaunchInvocationDeps } from '../launch/acp-launch-invocation'
import { resolveAcpLaunchInvocation } from '../launch/acp-structured-launch-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { enterAcpListingGate } from './acp-listing-launch-gate'
import { AcpListingRefused } from './acp-listing-refused'

export { AcpListingRefused }

/** Resolves a model listing's invocation with saved-environment fallback for non-recovery lookups. */
export function resolveAcpListingInvocation(
  accountSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps & {
    resolveSavedEnvironment?: () => Promise<Record<string, string>>
  },
  options: {
    lookup: AgentModelCatalogLookup
    cwd: string
    operation?: StructuredAgentResolutionOperation
  }
): Promise<AcpLaunchInvocation> {
  return resolveAcpLaunchInvocation(accountSpec, accountHome, {
    ...deps,
    ...(options.lookup !== 'recover'
      ? {
          resolveEnvironment: deps.resolveSavedEnvironment ?? deps.resolveEnvironment,
          refreshEnvironmentAfterMiss: undefined
        }
      : {}),
    operation: options.operation,
    resolveWorkingDirectory: () => options.cwd
  })
}

/** A listing reads the account files a chat start writes, for the method saved now (right after a
 *  switch, before any chat). Files that can't be prepared never fail the listing: the server lists
 *  from what it has, as before. Only an account that refuses the listing, or a listing that went
 *  stale, stops here. */
export async function prepareAcpListingAccount(
  spec: Pick<AcpLaunchSpec, 'account' | 'launchAccount'>,
  env: Readonly<Record<string, string>>,
  antigravityChatAuth: AntigravityChatAuthConfig | undefined,
  assertCurrent: () => void,
  envToDelete?: readonly string[],
  invocation?: { command?: string; prefixArgs?: readonly string[]; explicitCommand?: boolean }
): Promise<void> {
  // Saved accounts in one home (agy's): a listing reads the selected account's models too.
  if (!antigravityChatAuth && !spec.launchAccount) {
    return
  }
  await spec.account
    .prepare?.(env, antigravityChatAuth, assertCurrent, 'listing', envToDelete, invocation)
    .catch((error: unknown) => {
      if (error instanceof AcpListingRefused) {
        throw error
      }
      console.warn('[acp-listing] account files not prepared for a model listing:', error)
    })
  assertCurrent()
}

export type AcpListingAccountLaunch = {
  spec: Pick<AcpLaunchSpec, 'account' | 'launchAccount' | 'startSharedProcess'>
  command?: string
  prefixArgs?: readonly string[]
  configuredProgram?: string
  env: Readonly<Record<string, string>>
  envToDelete?: readonly string[]
  antigravityChatAuth?: AntigravityChatAuthConfig
}

export async function prepareAcpListingLaunchAccount(
  launch: AcpListingAccountLaunch,
  assertCurrent: () => void
): Promise<void> {
  if (launch.spec.startSharedProcess) {
    await launch.spec.startSharedProcess(launch)
    assertCurrent()
  }
  return prepareAcpListingAccount(
    launch.spec,
    launch.env,
    launch.antigravityChatAuth,
    assertCurrent,
    launch.envToDelete,
    {
      command: launch.command,
      prefixArgs: launch.prefixArgs,
      explicitCommand: Boolean(launch.configuredProgram)
    }
  )
}

/** Enters the agent's launch gate, then prepares the account as a listing does. A sign-in switch
 *  that starts meanwhile aborts the returned signal and fails `check`, so nothing spawns after it;
 *  the caller leaves the gate once its process is done. */
export async function enterAcpListingAccount(
  launch: AcpListingAccountLaunch & { spec: Pick<AcpLaunchSpec, 'launchGate'> },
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
    await prepareAcpListingLaunchAccount(launch, current)
    current()
  } catch (error) {
    gate.leave()
    throw error
  }
  return { ...gate, signal: gated }
}
