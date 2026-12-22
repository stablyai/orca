import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../shared/agent-session/identity/orca-session-address'
import type {
  AgentCloseResult,
  BotChatCloseResult
} from '../../shared/agent-conversations/agent-chat-close-result'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalDurationFlag } from '../workspaces/worktree-ps-recent'

/** The caller's chat and bot token belong to this host; a paired host never receives them. */
function closeCaller(remote: boolean) {
  if (remote) {
    return {}
  }
  const botToken = readInjectedBotToken()
  return { ...callerChat(), ...(botToken ? { botToken } : {}) }
}

export const closeAgentChats: CommandHandler = async ({ client, flags, json }) => {
  const state = getRequiredStringFlag(flags, 'state')
  const olderThanMs = getOptionalDurationFlag(flags, 'older-than')
  if (state !== 'done' || !olderThanMs || !Number.isSafeInteger(olderThanMs)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --state done and a positive --older-than age.'
    )
  }
  const { result } = await client.call<AgentCloseResult>('agent.close', {
    ...closeCaller(client.isRemote),
    state,
    olderThanMs,
    probe: flags.has('probe')
  })
  const counts = Object.entries(result.skippedByReason).map(
    ([reason, count]) => `${reason}=${count}`
  )
  console.log(
    json
      ? JSON.stringify(result, null, 2)
      : `${result.candidates} candidate(s), ${result.closed} closed, ${result.skipped} skipped${counts.length ? ` (${counts.join(', ')})` : ''}.`
  )
}

export const closeBotChat: CommandHandler = async ({ client, flags, json }) => {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run this command from the bot chat on its own host, not through a paired runtime.'
    )
  }
  const id = getRequiredStringFlag(flags, 'id')
  const sessionId = parseOrcaSessionAddress(id) ?? id
  if (!isOrcaSessionId(sessionId)) {
    throw new RuntimeClientError('invalid_argument', 'Pass an Orca session ID.')
  }
  const expectPane = getOptionalStringFlag(flags, 'expect-pane')
  const expectUpdatedAt = getOptionalNonNegativeIntegerFlag(flags, 'expect-updated-at')
  const { result } = await client.call<BotChatCloseResult>('bots.chats.close', {
    ...closeCaller(false),
    sessionId,
    ...(expectPane === undefined ? {} : { expectPane }),
    ...(expectUpdatedAt === undefined ? {} : { expectUpdatedAt }),
    probe: flags.has('probe')
  })
  console.log(
    json
      ? JSON.stringify(result, null, 2)
      : `${id}${result.paneId ? ` (${result.paneId})` : ''}: ${result.reason}`
  )
}
