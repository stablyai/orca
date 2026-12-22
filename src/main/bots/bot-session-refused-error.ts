import type { Bot } from '../../shared/bot-types'
import {
  BotFailureError,
  isGenericGroupUnsupportedRefusal
} from '../../shared/bots/bot-failure-copy'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  agentSessionRefusalCauseParts,
  agentSessionStartRefusalParts,
  agentSessionWriteNoticeEnglish
} from '../../shared/agent-session/failures/agent-session-refusal-notice'
import {
  agentSessionRefusalReference,
  type AgentSessionRefusalReference,
  type AgentSessionWireRefusal
} from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionRefusalFailure } from '../../shared/agent-session/failures/agent-session-write-failure'

/** A bot chat its agent refused to open: people read the sentence, clients word the refusal in `data`. */
export class BotSessionRefusedError extends Error {
  readonly data: { refusal: AgentSessionRefusalReference }

  constructor(agent: string, refusal: AgentSessionWireRefusal) {
    const agentName = tuiAgentDisplayName(agent)
    super(
      agentSessionWriteNoticeEnglish(
        agentSessionStartRefusalParts(
          agentSessionRefusalFailure(refusal),
          agentName ? { agentName } : {}
        )
      )
    )
    this.name = 'BotSessionRefusedError'
    this.data = { refusal: agentSessionRefusalReference(refusal) }
  }
}

/** Wraps a failing group member's setup error with its bot identity and typed cause. */
export function botGroupMemberSetupError(bot: Bot, error: unknown): BotFailureError {
  if (error instanceof BotSessionRefusedError) {
    const { refusal } = error.data
    const extra = { botId: bot.id, refusal }
    if (refusal.code === 'structured_agent_session_unsupported') {
      if (refusal.details?.reason === 'workspaceMissing') {
        return new BotFailureError('groupBotWorkspaceMissing', { name: bot.name }, extra)
      }
      if (refusal.details?.reason === 'workspaceMissingFolder') {
        return new BotFailureError('groupBotHomeFolderMissing', { name: bot.name }, extra)
      }
      if (refusal.details?.reason === 'workspaceAccessDenied') {
        return new BotFailureError('groupBotHomeFolderInaccessible', { name: bot.name }, extra)
      }
    }
    const agentName = tuiAgentDisplayName(bot.agent)
    if (refusal.details?.reason === 'cliMissing' && agentName) {
      return new BotFailureError(
        'groupBotAgentMissing',
        { name: bot.name, agent: agentName },
        extra
      )
    }
    if (!isGenericGroupUnsupportedRefusal(refusal)) {
      const cause = agentSessionRefusalCauseParts(
        agentSessionRefusalFailure(refusal),
        agentName ? { agentName } : {}
      )
      if (cause.length > 0) {
        return new BotFailureError(
          'groupBotSessionRefused',
          { name: bot.name, reason: agentSessionWriteNoticeEnglish(cause) },
          extra
        )
      }
    }
    return new BotFailureError('groupBotSetupFailed', { name: bot.name }, extra)
  }
  return new BotFailureError('groupBotSetupFailed', { name: bot.name }, { botId: bot.id })
}
