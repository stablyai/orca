import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import type {
  StructuredAgentCopyLaunch,
  StructuredAgentSessionRuntimeDeps
} from '../installation/structured-agent-session-runtime-contract'

type ResolveAgentCopyLaunch = (agent: string, copyId: string) => StructuredAgentCopyLaunch | null

/** The launch of the copy a chat runs as, or null for the agent itself. A copy deleted since its
 *  chat began refuses, so the chat never quietly runs as its agent. */
export function agentCopyLaunch(
  resolve: ResolveAgentCopyLaunch | undefined,
  agent: string,
  agentCopy: string | undefined
): StructuredAgentCopyLaunch | null {
  const copyId = agentCopyForAgent(agentCopy, agent)
  if (!copyId) {
    return null
  }
  const copy = resolve?.(agent, copyId)
  if (!copy) {
    throw new Error(`Unknown agent copy "${copyId}"`)
  }
  return copy
}

/** A copy's environment: its own variables over the base one, in place of its agent's. */
export function agentCopyEnvironment(
  base: () => Promise<Record<string, string>>,
  copy: Pick<StructuredAgentCopyLaunch, 'launchEnv'>
): () => Promise<Record<string, string>> {
  return async () => overlayEnvironmentVariables(await base(), copy.launchEnv, process.platform)
}

export async function launchArgsSetEffort(
  deps: Pick<StructuredAgentSessionRuntimeDeps, 'resolveLaunchArgs' | 'resolveAgentCopyLaunch'>,
  agent: string,
  agentCopy?: string
): Promise<boolean> {
  const copy = agentCopyLaunch(deps.resolveAgentCopyLaunch, agent, agentCopy)
  const args = copy?.launchArgs ?? (await deps.resolveLaunchArgs(agent))
  const effort = getAgentSessionOptionLaunchCatalog(agent)?.unknownModelOptions?.find(
    (option) => option.id === 'effort'
  )
  return effort?.apply.removeAgentArgs?.(args).length !== args.length
}
