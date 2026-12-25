import type { EnrichedAgentHookEventPayload } from './status-row-types'

/** What a removed row leaves behind: its resume identity, claiming no live work. */
export function retainedProviderSessionRow(
  row: EnrichedAgentHookEventPayload | null | undefined
): EnrichedAgentHookEventPayload | null {
  // An ended attach proves nothing about the pane's next program: it must be proven again.
  const entry = row?.attachedFrom
    ? { ...row, executionHost: undefined, ...row.attachedFrom, attachedFrom: undefined }
    : row
  if (
    !entry?.providerSession ||
    !entry.payload.agentType ||
    entry.payload.agentType === 'unknown'
  ) {
    return null
  }
  const { launchToken: _launchToken, paneSleep: _paneSleep, ...resumeIdentity } = entry
  return { ...resumeIdentity, providerSessionOnly: true, retainedForLiveness: true }
}
