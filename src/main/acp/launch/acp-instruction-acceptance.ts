import type { AcpInstructionsLaunch } from './acp-instructions'
import type { InitializeResponse } from '../generated/acp-protocol.generated'

export function acpAcceptedInstructions(
  launch: AcpInstructionsLaunch,
  initialized: InitializeResponse,
  agentName: string
): { sessionMetaRefused: boolean; systemPrompt?: AcpInstructionsLaunch['systemPrompt'] } {
  const { systemPrompt } = launch
  const sessionMetaRefused = Boolean(
    launch.sessionMeta && launch.takesSessionMeta && !launch.takesSessionMeta(initialized)
  )
  const systemPromptRefused =
    systemPrompt && initialized.agentCapabilities?.sessionCapabilities?.systemPrompt == null
  if ((sessionMetaRefused || systemPromptRefused) && !launch.sessionInstructionsOptional) {
    const version = initialized.agentInfo?.version
    throw new Error(
      `${agentName}${version ? ` ${version}` : ''} cannot take this chat's standing instructions, so it did not start`
    )
  }
  return { sessionMetaRefused, systemPrompt: systemPromptRefused ? undefined : systemPrompt }
}
