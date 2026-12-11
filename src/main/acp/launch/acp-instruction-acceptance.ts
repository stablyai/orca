import type { AcpInstructionsLaunch } from './acp-instructions'
import type { InitializeResponse } from '../generated/acp-protocol.generated'

/** The launch's system prompt when the agent can take it; a required one it cannot take refuses the start. */
export function acpAcceptedSystemPrompt(
  launch: AcpInstructionsLaunch,
  initialized: InitializeResponse,
  agentName: string
): AcpInstructionsLaunch['systemPrompt'] | undefined {
  const { systemPrompt } = launch
  if (!systemPrompt || initialized.agentCapabilities?.sessionCapabilities?.systemPrompt != null) {
    return systemPrompt
  }
  if (!launch.sessionMetaOptional) {
    const version = initialized.agentInfo?.version
    throw new Error(
      `${agentName}${version ? ` ${version}` : ''} cannot take this chat's standing instructions, so it did not start`
    )
  }
  return undefined
}
