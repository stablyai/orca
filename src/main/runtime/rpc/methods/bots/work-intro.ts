// Whether this computer's owner still has to hear that how bots work is theirs to change, and the
// bot's sentence that says so (see bot-work-intro.ts in shared).
import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import type { BotWorkChoiceDefaults } from '#shared/bots/settings/bot-work-choices'
import {
  BOT_WORK_TOPICS,
  type BotWorkIntro,
  type BotWorkTopic
} from '#shared/bots/settings/bot-work-intro'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { readBotTurn } from '../orchestration/messaging/bot-turn-read'
import type { BotItemWriter } from './items/items-caller'

const readIntro = (runtime: OrcaRuntimeService): BotWorkIntro | undefined =>
  runtime.parts.host.requireStore().getSettings().botWorkIntro

/** The topics the owner already chose themselves; a teammate may have chosen for a shared bot. */
const chosenTopics = (settings: BotWorkChoiceDefaults, bots: readonly Bot[]): BotWorkTopic[] =>
  BOT_WORK_TOPICS.filter(
    (topic) =>
      settings[topic === 'codeWork' ? 'botCodeWork' : 'botQuestions'] !== undefined ||
      bots.some((bot) => bot[topic] !== undefined && !bot.shares?.length)
  )

/** Decided once: the card for an owner whose bot already used a worker or an item. Who has chosen
 *  needs no card, nor the sentence about it. */
export async function decideBotWorkIntro(
  runtime: OrcaRuntimeService,
  bots: readonly Bot[]
): Promise<BotWorkIntro | undefined> {
  try {
    const store = runtime.parts.host.requireStore()
    const chosen = chosenTopics(store.getSettings(), bots)
    const used =
      !readIntro(runtime) && chosen.length === 0 ? await usedBefore(runtime, bots) : false
    if (used === null) {
      return undefined
    }
    // Read after the wait, as another call may have decided meanwhile.
    const saved = readIntro(runtime)
    const told = saved === 'card' ? [] : (saved ?? [])
    const next =
      saved && chosen.every((topic) => told.includes(topic))
        ? saved
        : used
          ? 'card'
          : [...new Set([...told, ...chosen])]
    if (next !== saved) {
      store.updateSettings?.({ botWorkIntro: next }, { notifyListeners: true })
    }
    return next
  } catch (error) {
    console.warn('[bots] could not decide the work settings intro', error)
    return undefined
  }
}

/** Null when it can't be read now. */
async function usedBefore(runtime: OrcaRuntimeService, bots: readonly Bot[]) {
  if (bots.length === 0) {
    return false
  }
  const hasItem = await runtime.parts.bots.botItems.numbers.known()
  return (
    hasItem &&
    (hasItem(1) ||
      (await Promise.all(bots.map(({ id }) => runtime.parts.bots.botWork.hasStarted(id)))).includes(
        true
      ))
  )
}

// The turn told last, as an answer holds at most one of the sentences.
let toldTurn = ''

/** The sentence `findWriter`'s bot owes about `topic`; `take` wins it for one answer. Null when nothing is owed. */
export const prepareBotWorkIntroTip = (...args: Parameters<typeof prepareTip>) =>
  prepareTip(...args).catch((error: unknown) => {
    console.warn('[bots] the work settings tip failed', error)
    return null
  })

async function prepareTip(
  runtime: OrcaRuntimeService,
  findWriter: () => BotItemWriter | null,
  topic: BotWorkTopic
): Promise<{ tip: string; take: () => boolean } | null> {
  const owed = (state: BotWorkIntro | undefined): state is BotWorkTopic[] =>
    Array.isArray(state) && !state.includes(topic)
  // Finding the writer reads the database, so not once the owner was told.
  const writer = owed(await decideBotWorkIntro(runtime, runtime.parts.bots.records.list()))
    ? findWriter()
    : null
  if (!writer) {
    return null
  }
  const tip = botWorkChoiceTexts(runtime.parts.bots.records.workChoices(writer.bot))[topic].introTip
  if (tip === null) {
    return null
  }
  const turn = await ownersTurnInOrca(runtime, writer)
  if (!turn) {
    return null
  }
  const take = () => {
    const now = readIntro(runtime)
    if (!owed(now) || toldTurn === turn) {
      return false
    }
    toldTurn = turn
    runtime.parts.host
      .requireStore()
      .updateSettings?.({ botWorkIntro: [...now, topic] }, { notifyListeners: true })
    return true
  }
  return { tip, take }
}

/** The running turn, if the owner asked it in their own chat in Orca: only there does the
 *  sentence's link open. Each check names what is allowed, so a place Orca can't tell is not. */
async function ownersTurnInOrca(
  runtime: OrcaRuntimeService,
  { sessionId, actor }: BotItemWriter
): Promise<string | null> {
  if ([sessionId, actor.chatId].some(isBotGroupMemberSession)) {
    return null
  }
  const { turn, triggeredBy } = await readBotTurn(
    runtime,
    runtime.parts.orchestration.getOrchestrationDb(),
    sessionId
  )
  // No person's message opened the running turn: a chat app may never get its answer.
  if (turn.rootItemId === null || turn.readBack) {
    return null
  }
  if (turn.automationRun || triggeredBy || turn.requestIds.length > 0) {
    return null
  }
  if (turn.typedByAnother || turn.sentByAgentCli) {
    return null
  }
  const link = runtime.parts.bots.getExternalConversationSeam()?.linkForSession(sessionId)
  const own =
    turn.askers.length > 0 &&
    turn.askers.every((asker) => asker.kind === 'owner') &&
    // What the owner types into a thread's chat can post to that thread.
    (!link || link.bot?.kind === 'bot-chat')
  return own ? `${sessionId}:${turn.rootItemId}` : null
}
