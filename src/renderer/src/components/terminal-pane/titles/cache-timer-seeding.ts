import { isClaudeAgent } from '../../../../../shared/agent-status/title/agent-title-identity'
import { detectAgentStatusFromTitle as classifyTitleActivity } from '../../../../../shared/agent-status/title/agent-title-status'
import {
  getClaudeHookRestStartedAt,
  hasClaudeHookRequestEvidence,
  type PromptCacheAgentStatus,
  type PromptCacheTimerEntry
} from '@/store/terminals/prompt-cache-timer'

export function resolveInitialTitleCacheTimerEntry(args: {
  rawTitle: string
  allowInitialIdleSeed: boolean
  existingEntry: PromptCacheTimerEntry | null | undefined
  activeHookStatus?: PromptCacheAgentStatus
}): PromptCacheTimerEntry | null {
  const { rawTitle, allowInitialIdleSeed, existingEntry, activeHookStatus } = args
  if (!allowInitialIdleSeed || existingEntry !== undefined) {
    return null
  }
  if (activeHookStatus?.agentType === 'claude') {
    if (activeHookStatus.sessionBoundary === true) {
      return null
    }
    const restStartedAt = getClaudeHookRestStartedAt(activeHookStatus)
    if (restStartedAt !== null) {
      return restStartedAt
    }
    return hasClaudeHookRequestEvidence(activeHookStatus) ? 'requested' : null
  }
  // Never start a countdown from a bare idle title on reattach; only working titles prove an active request.
  return isClaudeAgent(rawTitle) && classifyTitleActivity(rawTitle) === 'working'
    ? 'requested'
    : null
}
