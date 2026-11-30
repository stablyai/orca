import { useRef } from 'react'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import type { AiVaultSessionResumeState } from '../session-actions/ai-vault-session-resume'
import type { AiVaultResumeInChatEligibility } from '../session-actions/ai-vault-session-resume-in-chat'
import {
  resumeAiVaultSessionHere,
  type AiVaultResumeHere
} from '../session-actions/ai-vault-session-resume-here'
import {
  resolveAiVaultSessionRowChatActions,
  type AiVaultSessionRowChatActions
} from '../session-actions/ai-vault-session-chat-action'

export function useAiVaultResumeHerePicker({
  resumeHere,
  getOriginalPaneTarget,
  isStructuredSessionOpen,
  getSessionResumeState,
  getSessionResumeInChat,
  searchHits,
  onJumpToOriginalPane,
  onResume,
  onResumeInNewChat
}: {
  resumeHere?: AiVaultResumeHere
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  isStructuredSessionOpen: (session: AiVaultSession) => boolean
  getSessionResumeState: (session: AiVaultSession) => AiVaultSessionResumeState
  getSessionResumeInChat: (session: AiVaultSession) => AiVaultResumeInChatEligibility
  searchHits?: ReadonlyMap<string, AiVaultSearchHit>
  onJumpToOriginalPane: (session: AiVaultSession) => void | Promise<boolean>
  onResume: (session: AiVaultSession, worktreeId: string) => void
  onResumeInNewChat: (session: AiVaultSession, worktreeId: string) => void
}): (session: AiVaultSession) => boolean {
  const pickInFlight = useRef(false)
  const pickHere = (session: AiVaultSession): boolean => {
    if (!resumeHere) {
      return false
    }
    if (pickInFlight.current) {
      return true
    }
    const actions = resolveAiVaultSessionRowChatActions({
      session,
      originalPaneTarget: getOriginalPaneTarget(session),
      structuredSessionOpen: isStructuredSessionOpen(session),
      resumeState: getSessionResumeState(session),
      resumeInChat: getSessionResumeInChat(session),
      searchHit: searchHits?.get(session.id)
    })
    if (resumeHere.alongside) {
      return pickAlongside(session, actions, resumeHere)
    }
    const picked = resumeAiVaultSessionHere({
      session,
      here: resumeHere,
      actions,
      jump: onJumpToOriginalPane
    })
    if (!picked) {
      return false
    }
    pickInFlight.current = true
    const release = (): void => {
      pickInFlight.current = false
    }
    void picked.then(release, release)
    return true
  }
  // The row's own Resume and Resume in New Chat, so their eligibility and ownership checks hold.
  const pickAlongside = (
    session: AiVaultSession,
    actions: AiVaultSessionRowChatActions,
    here: AiVaultResumeHere
  ): boolean => {
    if (actions.canJumpToOriginalPane) {
      onJumpToOriginalPane(session)
    } else if (session.structuredSession && actions.resumeWorktreeId) {
      onResume(session, actions.resumeWorktreeId)
    } else if (actions.resumeInNewChatWorkspaceId) {
      onResumeInNewChat(session, actions.resumeInNewChatWorkspaceId)
    } else {
      return false
    }
    here.dismiss()
    return true
  }

  return pickHere
}
