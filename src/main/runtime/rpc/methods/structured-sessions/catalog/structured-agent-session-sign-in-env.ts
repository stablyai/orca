import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isAgentSessionHandleProvider } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionSignInEnv } from '../../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isNativeLocalLocation } from '../../../../../../shared/execution-host/execution-host'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { acpLaunchSpecForAccount } from '../../../../../acp/launch/acp-launch-command'
import { acpLaunchSpecFor } from '../../../../../acp/launch/acp-launch-registry'
import { structuredAgentSettingsEnv } from '../../../../agent-session/environment/structured-agent-launch-env'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

/** The account-home variable as `provider`'s chat launch sets it, so a sign-in terminal writes where
 *  the chat reads; only for a native-local, non-Claude/Codex chat. `launchEnv` is the
 *  agent's configured overlay; nothing else of it leaves the host. */
export function agentSessionSignInAccountEnv(
  provider: string,
  home: AgentSessionAccountHome,
  launchEnv: Record<string, string>
): Record<string, string> {
  if (!isLegacyAgentSessionAccountHome(home)) {
    return {}
  }
  const spec = acpLaunchSpecFor(provider)
  if (!spec) {
    // A non-ACP chat (Pi) launches with the record's home as it is, as pinnedAgentSessionLaunchEnv sets it.
    return { [home.variable]: home.path }
  }
  const backend = spec.hostBackend
  // A host program's Orca home (agy's) copies its login from the program's own home.
  if (backend?.pins(home) && !backend.ownLogin?.(home)) {
    return {}
  }
  const account = acpLaunchSpecForAccount(spec, home).account
  if (!('accountHomeVariable' in account.pin)) {
    return {}
  }
  const applied = account.environment(home, launchEnv)
  const variables = [account.pin.accountHomeVariable, ...(account.pin.launchVariables ?? [])]
  const result: Record<string, string> = {}
  for (const variable of variables) {
    const value = applied[variable]
    if (value !== undefined) {
      result[variable] = value
    }
  }
  return result
}

export const STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS = [
  defineMethod({
    name: 'agentSession.signInEnv',
    permission: 'workspace',
    share: 'not-shared',
    params: OptionsParams,
    handler: async ({ sessionId }, ctx): Promise<AgentSessionSignInEnv> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const saved = host.deps.store.getRecord(sessionId)
      // Claude and Codex sign in to a managed or system account; a WSL or remote chat's home isn't this host's.
      if (
        !saved ||
        isAgentSessionHandleProvider(saved.provider) ||
        !isNativeLocalLocation(saved.location)
      ) {
        return { env: {} }
      }
      // The account the chat's next turn launches on, as its launch resolves it.
      const home =
        (await host.deps.launchAccountHome?.(saved).catch(() => null)) ?? saved.accountHome
      const settings = ctx.runtime.requireStore().getSettings()
      return {
        env: agentSessionSignInAccountEnv(
          saved.provider,
          home,
          structuredAgentSettingsEnv(saved.provider, settings)
        )
      }
    }
  })
]
