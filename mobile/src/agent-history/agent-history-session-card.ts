import { isPathInsideOrEqual } from '../../../src/shared/file-access/cross-platform-path'
import { latestSessionConversationTurn } from '../../../src/shared/ai-vault/session-display/ai-vault-session-display'
import {
  agentLabel,
  aiVaultRowAgent
} from '../../../src/shared/ai-vault/session-display/ai-vault-session-filters'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'

import { aiVaultSessionMessageCountKnown } from '../../../src/shared/ai-vault/session-display/cursor-acp-session-path'
import type { Translate } from '../i18n/mobile-i18n'

type MobileAgentHistoryCard = {
  agent: ReturnType<typeof aiVaultRowAgent>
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

// No host id in session rows; current-worktree membership uses equal/descendant cwd prefix, matching desktop.
export function isSessionInActiveWorktree(
  session: Pick<AiVaultSession, 'cwd'>,
  activeWorktreePath: string | null
): boolean {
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
  const latestTurn = latestSessionConversationTurn(session)
  const updatedAtMs = Date.parse(session.updatedAt ?? session.modifiedAt)
  return {
    agent: aiVaultRowAgent(session),
    agentLabel: agentLabel(aiVaultRowAgent(session)),
    title: session.title || t('agentHistory.sessionCard.untitledSession', 'Untitled session'),
    forked: session.forked === true,
    lastMessage: latestTurn?.text.trim() ?? '',
    messageCount: aiVaultSessionMessageCountKnown(session) ? session.messageCount : null,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : null,
    isCurrentWorktree: isSessionInActiveWorktree(session, activeWorktreePath)
  }
}
