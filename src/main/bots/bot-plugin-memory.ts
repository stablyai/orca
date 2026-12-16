import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalTurnOpener } from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { untrustedContent } from '../../shared/quoted-text-fence'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { getPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { isUntaggedUserMessage } from './bot-turn-rows'
import { typedByKnownOther } from './bot-typed-in-orca'

export type BotPluginMemory = ReturnType<typeof createBotPluginMemory>

function privateMemoryText(bot: Bot, message: AgentJournalMessageItem): string | null {
  if (!isUntaggedUserMessage(message) || typedByKnownOther(bot, message.typedBy)) {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? redactSecretLike(text).slice(0, 8000) : null
}

export function createBotPluginMemory(botById: (id: string) => Bot | undefined) {
  function selected(id: string, sessionId: string) {
    const bot = botById(id)
    return bot?.memoryPlugin &&
      bot.chatSessionId === sessionId &&
      !bot.shares?.length &&
      !bot.members.length
      ? bot
      : null
  }
  async function call(
    bot: Bot,
    sessionId: string,
    message: AgentJournalMessageItem,
    phase: 'beforeTurn' | 'afterTurn'
  ) {
    const key = bot.memoryPlugin
    const service = getPluginServiceForRpc()
    const plugin = key && service?.findApprovedPlugin(key)
    if (
      !plugin ||
      !service ||
      plugin.manifest.manifestVersion !== 2 ||
      plugin.manifest.execution !== 'trusted-worker' ||
      !plugin.manifest.main
    ) {
      return null
    }
    const text = privateMemoryText(bot, message)
    if (!text) {
      return null
    }
    const budget = phase === 'beforeTurn' ? 1500 : 5000
    const current = () =>
      selected(bot.id, sessionId)?.memoryPlugin === key &&
      getPluginServiceForRpc() === service &&
      service.findApprovedPlugin(key) === plugin
    const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), budget, null)
    if (!worker || !current()) {
      return null
    }
    const result = await worker.memoryTurn?.(phase, bot.id, text, budget)
    return typeof result === 'string' && result.trim() && current()
      ? untrustedContent('Recalled bot memory', result.slice(0, 4000))
      : null
  }
  return {
    before(id: string, sessionId: string, message: AgentJournalMessageItem) {
      const bot = selected(id, sessionId)
      return bot ? withTimeout(call(bot, sessionId, message, 'beforeTurn'), 1500, null) : null
    },
    after(
      id: string,
      sessionId: string,
      turnId: string,
      readItems: (since: number | null) => Promise<TurnEndedRows>
    ) {
      const bot = selected(id, sessionId)
      if (!bot) {
        return
      }
      // Keep only the opener. Assistant output or later messages may quote other people.
      void readItems(null)
        .then(async (journal) => {
          const turn = journal.items.findLast(
            ({ body }) => body.kind === 'turn' && body.turnId === turnId
          )
          if (turn?.body.kind !== 'turn' || !turn.body.userItemId) {
            return
          }
          const body = agentJournalTurnOpener(journal, turn.body.userItemId)?.body
          if (body?.kind === 'message') {
            await call(bot, sessionId, body, 'afterTurn')
          }
        })
        .catch(() => {})
    }
  }
}
