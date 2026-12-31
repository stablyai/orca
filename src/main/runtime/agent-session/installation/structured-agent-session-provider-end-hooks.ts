import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

type ProviderEndHooks = Pick<
  StructuredAgentSessionHostDeps,
  'onRequestFailure' | 'onIdleProviderDeath' | 'onUserClosedProvider' | 'onLaunchEnded'
>

/** The hooks told when a request fails or a launch ends, leaving out any the runtime didn't give. */
export function providerEndHooks(deps: ProviderEndHooks): ProviderEndHooks {
  return {
    ...(deps.onRequestFailure ? { onRequestFailure: deps.onRequestFailure } : {}),
    ...(deps.onIdleProviderDeath ? { onIdleProviderDeath: deps.onIdleProviderDeath } : {}),
    ...(deps.onUserClosedProvider ? { onUserClosedProvider: deps.onUserClosedProvider } : {}),
    ...(deps.onLaunchEnded ? { onLaunchEnded: deps.onLaunchEnded } : {})
  }
}
