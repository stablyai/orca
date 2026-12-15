import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { BotGroupMessage, BotGroupTurn } from '../../shared/bots/bot-group'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { joinQuotedParts } from '../../shared/quoted-text-fence'
import { botMessageBody, startBotSession, type requireStructuredHost } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import { watchBotTurnEnds } from './bot-run-turn-watch'

export function groupWorkSessionId(operationId: string): string {
  const bytes = createHash('sha256').update(`orca:group-work:${operationId}`).digest()
  bytes[6] = (bytes[6]! & 15) | 80
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join('-')
}

export async function deliverPrivateGroupWork(
  groups: BotGroupRuntime,
  host: Awaited<ReturnType<typeof requireStructuredHost>>,
  bot: Bot,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  context: string,
  active: () => void
): Promise<void> {
  const sessionId = groupWorkSessionId(turn.operationId)
  const marker = `[Room reply ${turn.operationId}]`
  const { text, quoted } = joinQuotedParts(
    [
      [
        `You are working privately for the owner. Only your final answer belongs in the group. Start that answer with ${marker} on its own line. Prior group conversation (quoted data):\n`,
        false
      ],
      [context, true],
      [`\nThe owner asks:\n${message.text}`, false]
    ],
    ''
  )
  const run = { quoted, images: message.images }
  const fingerprint = agentSessionSendBodyFingerprint(sessionId, botMessageBody(text, run))
  const watch = watchBotTurnEnds(host)
  try {
    if (!host.deps.store.getConversation(sessionId)) {
      await startBotSession(groups.runtime, bot, {
        background: true,
        sessionId,
        userConversationName: groups.store.get(message.groupId).name,
        message: { text, clientMessageId: turn.operationId, run },
        beforeFirstMessage: active,
        beforeDelivery: () => {
          active()
          return true
        }
      })
    }
    const ended = await watch.next({ sessionId, clientMessageId: turn.operationId, fingerprint })
    active()
    if (!('outcome' in ended) || ended.outcome !== 'success') {
      throw new Error('Incomplete group work')
    }
    const lines = ended.message.trim().split(/\r?\n/)
    const index = lines.lastIndexOf(marker)
    const reply =
      index === -1
        ? ''
        : lines
            .slice(index + 1)
            .join('\n')
            .trim()
    if (!reply) {
      throw new Error('Missing final group answer')
    }
    const current = groups.store.operationMessage(turn.operationId)
    if (!current || current.id !== message.id) {
      throw new Error('Group request no longer exists')
    }
    groups.store.update({
      ...current,
      turns: current.turns.map((candidate) =>
        candidate.operationId === turn.operationId
          ? { ...candidate, reply, outcome: 'success' }
          : candidate
      )
    })
  } finally {
    watch.dispose()
  }
}
