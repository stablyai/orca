import type { AgentProviderSessionMetadata } from '../agent-session-resume'

/** Agents whose transcript file, not only the session id, names the conversation they resume. */
export function providerSessionLocatorIdentifies(agent: string | undefined): boolean {
  return agent === 'pi' || agent === 'prime-agent'
}

/** Compare the provider-owned values that identify the CLI resume target.
 *  Pi-family transcript resumes use file identity; other agents use provider ids. */
export function agentProviderSessionsEqual(
  agent: string | undefined,
  left: AgentProviderSessionMetadata | undefined,
  right: AgentProviderSessionMetadata | undefined
): boolean {
  if (left === undefined || right === undefined) {
    return left === right
  }
  return (
    left.key === right.key &&
    left.id === right.id &&
    (!providerSessionLocatorIdentifies(agent) || left.transcriptPath === right.transcriptPath)
  )
}

/** Exact match across all metadata fields so unchanged frozen session objects can be reused. */
export function providerSessionMetadataEqual(
  continued: AgentProviderSessionMetadata | undefined,
  base: AgentProviderSessionMetadata,
  cwd: string | undefined,
  effort: string | undefined,
  permissionMode: string | undefined
): continued is AgentProviderSessionMetadata {
  return (
    continued !== undefined &&
    continued.key === base.key &&
    continued.id === base.id &&
    continued.transcriptPath === base.transcriptPath &&
    continued.cwd === cwd &&
    continued.effort === effort &&
    continued.permissionMode === permissionMode
  )
}
