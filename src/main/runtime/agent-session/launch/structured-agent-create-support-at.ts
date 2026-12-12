import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentCreateSupportReply } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-create-support-reply'
import type { AgentCliInstallationProblem } from '../../../../shared/agent-launch/catalog/agent-cli-installation-problem'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveHostStructuredAgentCreateSupport } from './structured-agent-launch-support'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

export function requireRegisteredStructuredAgent(agent: StructuredAgentId) {
  const definition = structuredAgentRuntimeMetadata(agent)?.definition
  if (!definition) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'hostUnsupported'
    })
  }
  return definition
}

/** Whether a new chat of `agent` can start at `location`, in the folder `workspacePath` names.
 *  `requireChatToolIdentity` is for a chat that must run Orca commands as itself. */
export async function structuredAgentCreateSupportAt(
  input: Parameters<typeof resolveHostStructuredAgentCreateSupport>[0] & {
    location: AgentSessionExecutionLocation
    agent: StructuredAgentId
    requireChatToolIdentity?: boolean
    /** The account a new chat would launch on, read without side effects. */
    accountHome: () => Promise<AgentSessionAccountHome>
  }
): Promise<
  StructuredAgentCreateSupportReply & {
    installation?: AgentCliInstallationProblem
    /** Why the chat's tools would not run Orca commands as the chat; host-side only. */
    chatToolIdentityGap?: string
  }
> {
  const { resolveHostStructuredAgentCreateSupport: resolveSupport } =
    await import('./structured-agent-launch-support')
  const { installedVersion, ...support } = await resolveSupport(input)
  if (support.supported && input.requireInstalledChatProgram) {
    const { structuredAgentChatProgramNeedsInstall } =
      await import('./structured-agent-availability')
    if (await structuredAgentChatProgramNeedsInstall(input.agent, input.runtime)) {
      return { supported: false, reason: 'chat-program' }
    }
  }
  if (support.supported && input.requireChatToolIdentity) {
    const identityGap = structuredAgentRuntimeMetadata(input.agent)?.chatToolIdentityGap
    const gap = identityGap ? await identityGap(await input.accountHome(), installedVersion) : null
    if (gap !== null) {
      return { supported: false, chatToolIdentityGap: gap }
    }
  }
  return support
}

/** What a caller says about its launch, beside where and which agent. */
export type StructuredAgentCreateSupportOptions = Pick<
  Parameters<typeof structuredAgentCreateSupportAt>[0],
  'requireInstalledChatProgram' | 'requireChatToolIdentity' | 'resumesConversation'
>
