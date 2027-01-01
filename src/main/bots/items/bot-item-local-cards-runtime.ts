// Runtime wiring for item question cards in Telegram and Feishu / Lark chats.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { recordBotItemCardAnswer, runtimeBotItemAnswerDeps } from './bot-item-answer-admission'
import { installLocalItemCards, LocalItemCards } from './bot-item-local-cards'
import { runtimeBotItemSlackDrain } from './bot-item-question-origin-runtime'
import { botWantsNoCards } from './bot-item-slack-drain-confirm'

const runtimeLocalItemCards = (runtime: OrcaRuntimeService): LocalItemCards =>
  new LocalItemCards({
    queue: (local) => runtimeBotItemSlackDrain(runtime, local),
    existingStore: () => runtime.parts.bots.botItems.existingStore(false),
    put: async ({ source, externalId }, card, ref) => {
      const host = source === 'lark' ? runtime.parts.bots.larkHost : runtime.parts.bots.telegramHost
      return (await host?.bridge.putItemCard(externalId, card, ref)) ?? null
    },
    answerDeps: () => runtimeBotItemAnswerDeps(runtime),
    // A tap while the bot is being moved counts once it stays here.
    record: async (deps, answer, ...rest) =>
      (await runtime.parts.bots.records.departures.decided(answer.botId)) === 'gone'
        ? { outcome: 'refused', reason: 'bot_not_found' }
        : await recordBotItemCardAnswer(deps, answer, ...rest)
  })

/** Question cards in Telegram and Feishu / Lark chats, over this runtime's own connections. Also closes
 *  every app's open cards once their assistant is paused or its questions are switched off. */
export function installRuntimeLocalItemCards(runtime: OrcaRuntimeService): () => void {
  installLocalItemCards(runtimeLocalItemCards(runtime))
  const silenced = () =>
    runtime.parts.bots.records
      .list()
      .flatMap((bot) => (botWantsNoCards(bot) ? [bot.id] : []))
      .join()
  let last = silenced()
  const unwatch = runtime.parts.bots.onBotsWritten(() => {
    const now = silenced()
    if (now !== last) {
      last = now
      runtime.parts.bots.botItems.eachCardDrain((drain) => void drain.startRecovery())
    }
  })
  return () => {
    unwatch()
    installLocalItemCards(null)
  }
}
