import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { CodexHomeContext } from '../../shared/bots/bot-codex-home-context'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

export function ownerCodexHomeContext(
  bots: readonly Bot[],
  record: Pick<AgentSessionRecord, 'sessionId' | 'location' | 'provider'>,
  worker: () => boolean
): CodexHomeContext | undefined {
  const bot = botOfHomeWorkspace(bots, record.location.workspaceId)
  if (
    !bot?.codexHomeContext ||
    bot.shareViewer ||
    bot.agent !== 'codex' ||
    record.provider !== 'codex' ||
    (bot.chatAgent && bot.chatAgent !== 'codex') ||
    bot.launch?.model !== bot.codexHomeContext.model ||
    botHomeOfSession(bot, record.sessionId, createChatOrcaSessionIdResolver()) !== 'owner' ||
    worker()
  ) {
    return undefined
  }
  return bot.codexHomeContext
}
