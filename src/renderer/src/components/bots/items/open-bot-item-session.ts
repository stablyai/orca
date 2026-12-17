import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

export async function openBotItemSession(bot: Bot, address: string, opened: (() => void) | null) {
  if (bot.shareViewer) {
    return
  }
  const result = await callBotRpc<AgentShowResult>(bot, 'agent.show', {
    id: address,
    locateOnly: true
  }).catch(() => null)
  if (result?.openPane) {
    const { worktreeId, paneKey } = result.openPane
    const sessionId = chatPaneKeySessionId(paneKey)
    const pane = parsePaneKey(paneKey)
    if (result.kind === 'chat' && sessionId) {
      if (
        await activateAiVaultStructuredSession(
          { structuredSession: { workspaceId: worktreeId, sessionId } },
          undefined,
          botTarget(bot)
        )
      ) {
        opened?.()
      }
      return
    }
    if (
      result.kind === 'terminal' &&
      !sessionId &&
      pane &&
      revealTerminalPane({ ...pane, worktreeId, executionHostId: bot.hostId })
    ) {
      opened?.()
      return
    }
  }
  toast.info(
    translate(
      'bots.items.link.sessionUnavailable',
      'No single open session found on this computer. It may be closed or asleep.'
    )
  )
}
