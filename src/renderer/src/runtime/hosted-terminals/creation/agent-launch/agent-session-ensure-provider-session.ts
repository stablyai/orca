import type { AgentProviderSessionMetadata } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  runtimeEnvironmentSupportsCapabilities,
  runtimeEnvironmentSupportsCapability
} from '../../../rpc/compatibility/runtime-capability-proof'
import { isRuntimeCompatBlockError } from '../../../rpc/compatibility/runtime-protocol-compat'
import { toHostSessionPaneKey } from '../../../../../../shared/workspace-layout/terminal-surface-id'

const RESUME_EFFORT_CAPABILITY = [AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY] as const
const RESUME_MODEL_CAPABILITY = [AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY] as const
const RESUME_EFFORT_AND_MODEL_CAPABILITIES = [
  AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
] as const

/** The provider session an ensureAgentSession call may send to this host; older hosts' strict schema rejects `cwd` and `permissionMode`, and capability-gates `effort` and `model`. */
export async function agentProviderSessionForHostEnsure(
  environmentId: string,
  providerSession: AgentProviderSessionMetadata
): Promise<AgentProviderSessionMetadata> {
  const { cwd: _cwd, model, effort, permissionMode: _permissionMode, ...identity } = providerSession
  if (!effort && !model) {
    return identity
  }
  const capabilities =
    effort && model
      ? RESUME_EFFORT_AND_MODEL_CAPABILITIES
      : effort
        ? RESUME_EFFORT_CAPABILITY
        : RESUME_MODEL_CAPABILITY
  const supported = await hostAcceptsOptionalCapabilities(environmentId, capabilities)
  const acceptsEffort = Boolean(effort && supported[0])
  const acceptsModel = Boolean(model && supported[effort ? 1 : 0])
  return {
    ...identity,
    ...(acceptsEffort ? { effort } : {}),
    ...(acceptsModel ? { model } : {})
  }
}

async function hostAcceptsOptionalCapabilities(
  environmentId: string,
  capabilities: readonly (
    | typeof AGENT_SESSION_RESUME_EFFORT_RUNTIME_CAPABILITY
    | typeof AGENT_SESSION_RESUME_MODEL_RUNTIME_CAPABILITY
  )[]
): Promise<boolean[]> {
  try {
    // Mark optional so an older host's negative verdict stays cached for the TTL instead of re-probing every pane.
    return await runtimeEnvironmentSupportsCapabilities(
      environmentId,
      capabilities,
      undefined,
      capabilities
    )
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return capabilities.map(() => false)
  }
}

/** The source pane a saved restore names, in the host's own keys, for hosts whose strict schema accepts it. */
export async function restoreSourcePaneOptions(
  environmentId: string,
  paneKey: string
): Promise<{ restoreSourcePaneKey?: string }> {
  try {
    return (await runtimeEnvironmentSupportsCapability(
      environmentId,
      AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY
    ))
      ? { restoreSourcePaneKey: toHostSessionPaneKey(paneKey) }
      : {}
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return {}
  }
}
