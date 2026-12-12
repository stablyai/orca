import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'
import { canResumeAiVaultSearchHit } from '../search/ai-vault-search-session'
import {
  aiVaultSessionRowResumeGating,
  type AiVaultSessionResumeState
} from './ai-vault-session-resume'
import type { AiVaultResumeInChatEligibility } from './ai-vault-session-resume-in-chat'
import {
  resolveAiVaultSessionSurfaceSwitchTargets,
  type AiVaultSessionSurfaceSwitchTargets
} from './ai-vault-session-surface-switch'

export type AiVaultSessionRowChatActions = AiVaultSessionSurfaceSwitchTargets & {
  canJumpToOriginalPane: boolean
  /** The row's own resume (▶) is greyed out; it is hidden instead while the chat is open. */
  resumeDisabled: boolean
  /** Dragging launches a new CLI, so it keeps the original content/launch gate. */
  dragDisabled: boolean
  /** Where ▶ resumes the session, or null when ▶ is greyed out or hidden. */
  resumeWorktreeId: string | null
}

export function resolveAiVaultSessionRowChatActions(args: {
  session: AiVaultSession
  originalPaneTarget: AiVaultOriginalPaneTarget | null
  /** A pane that would wake or already runs this session, even when no launch target resolves. */
  resumablePaneTarget?: AiVaultOriginalPaneTarget | null
  structuredSessionOpen: boolean
  resumeState: AiVaultSessionResumeState | null
  resumeInChat: AiVaultResumeInChatEligibility | null
  searchHit: AiVaultSearchHit | undefined
}): AiVaultSessionRowChatActions {
  const searchResumeAllowed = args.searchHit ? canResumeAiVaultSearchHit(args.searchHit) : true
  const paneOwnsSession = Boolean(args.resumablePaneTarget)
  const targets = resolveAiVaultSessionSurfaceSwitchTargets(
    args.session,
    args.resumeState,
    args.resumeInChat
  )
  const resumeGating = aiVaultSessionRowResumeGating(args.session, args.resumeState)
  const resumeLaunchDisabled = !searchResumeAllowed || resumeGating.resumeDisabled
  const resumeDisabled = !searchResumeAllowed || (resumeGating.resumeDisabled && !paneOwnsSession)
  return {
    canJumpToOriginalPane: Boolean(args.originalPaneTarget) || args.structuredSessionOpen,
    resumeDisabled,
    dragDisabled: resumeLaunchDisabled,
    resumeWorktreeId:
      args.structuredSessionOpen || resumeDisabled
        ? null
        : (args.resumeState?.worktreeId ?? args.resumablePaneTarget?.worktreeId ?? null),
    resumeInNewChatWorkspaceId: searchResumeAllowed ? targets.resumeInNewChatWorkspaceId : null,
    resumeInNewCliWorktreeId: searchResumeAllowed ? targets.resumeInNewCliWorktreeId : null
  }
}
