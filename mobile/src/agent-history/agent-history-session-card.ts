import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { sessionListPreview } from '#shared/ai-vault/session-display/ai-vault-session-list-preview'
import { aiVaultAgentLabel, type AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'

import { aiVaultSessionMessageCountKnown } from '#shared/ai-vault/session-display/cursor-acp-session-path'
import type { Translate } from '../i18n/mobile-i18n'

type MobileAgentHistoryCard = {
  agent: AiVaultSession['agent']
  agentLabel: string
  title: string
  /** The session is a forked chat, so its title follows the fork mark. */
  forked: boolean
  lastMessage: string
  /** Null when the host cannot count this conversation. */
  messageCount: number | null
  updatedAtMs: number | null
  isCurrentWorktree: boolean
}

// Cached lists without a workspace catalog can still use the original path.
export function isSessionInActiveWorktree(
  session: Pick<AiVaultSession, 'cwd'> & { isCurrentWorktree?: boolean },
  activeWorktreePath: string | null
): boolean {
  if (session.isCurrentWorktree !== undefined) {
    return session.isCurrentWorktree
  }
  if (!activeWorktreePath || !session.cwd) {
    return false
  }
  return isPathInsideOrEqual(activeWorktreePath, session.cwd)
}

export function buildMobileAgentHistoryCard(
  session: AiVaultSession & { forked?: true },
  activeWorktreePath: string | null,
  t: Translate
): MobileAgentHistoryCard {
  const latestTurn = sessionListPreview(session)
  const updatedAtMs = Date.parse(session.updatedAt ?? session.modifiedAt)
  return {
    agent: session.agent,
    agentLabel: aiVaultAgentLabel(session.agent),
    title: session.title || t('agentHistory.sessionCard.untitledSession', 'Untitled thread'),
    forked: session.forked === true,
    lastMessage: latestTurn?.text?.trim() ?? '',
    messageCount: aiVaultSessionMessageCountKnown(session) ? session.messageCount : null,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : null,
    isCurrentWorktree: isSessionInActiveWorktree(session, activeWorktreePath)
  }
}
