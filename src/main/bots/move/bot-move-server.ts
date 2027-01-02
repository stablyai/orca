// What this computer and Orca Cloud say to each other about bots that move. The cloud gives such a bot a mark,
// new each time it goes to a computer, and that one sends it with every list: a list without it says nothing
// about the bot. Once a bot has a mark, only the word "deleted" deletes it there. These notes go along with a
// hello that is sent anyway, and what an answer leaves open goes with the next one.
import { z } from 'zod'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type BotMarkStore = Pick<RuntimeStore, 'getBots'> &
  StorePartsPick<{
    bots:
      | 'getBotOfferRow'
      | 'saveBotOfferRow'
      | 'getBotMarks'
      | 'getBotOldOwners'
      | 'getOurBots'
      | 'hasBotId'
  }>

/** Marks by bot. `deleted`: of those a person deleted here, each with the mark it had then, or '' if this
 *  computer knew none. The cloud's answer has the newer `marks` of the bots listed or deleted, and the
 *  `deleted` it has read. */
export type BotMarkNotes = {
  marks?: Record<string, string>
  deleted?: Record<string, string>
}

const isHere = (store: BotMarkStore, botId: string) =>
  store.getBots().some(({ id }) => id === botId)

/** What a whole list says beside its bots. Another account's cloud gave none of these marks. */
export function botMarksSaid(store: BotMarkStore, account: string): BotMarkNotes {
  const rows = store.parts.bots.getBotMarks().filter(([, row]) => row.account === account)
  const ours = new Set(store.parts.bots.getOurBots().map(({ id }) => id))
  const marks = rows.flatMap(([id, row]) => (ours.has(id) ? [[id, row.mark]] : []))
  // One that this version can't read is still here.
  const deleted = rows.flatMap(([id, row]) =>
    row.deleted && !store.parts.bots.hasBotId(id) ? [[id, row.mark]] : []
  )
  return {
    ...(marks.length ? { marks: Object.fromEntries(marks) } : {}),
    ...(deleted.length ? { deleted: Object.fromEntries(deleted) } : {})
  }
}

/** The answer to that list. A row that changed meanwhile, as in a step of a move, knows better. */
export function botMarksHeard(
  store: BotMarkStore,
  account: string,
  said: BotMarkNotes,
  answer: BotMarkNotes
): void {
  const { bots } = store.parts
  for (const [botId, mark] of Object.entries(answer.deleted ?? {})) {
    const row = bots.getBotOfferRow('botMark', botId)
    if (row?.deleted && row.account === account && row.mark === mark) {
      // Done, or the bot went on since and isn't this computer's to delete. One deleted without its
      // mark is still here for the cloud if that names it: the next list deletes it with that.
      const named = mark === '' ? answer.marks?.[botId] : undefined
      bots.saveBotOfferRow('botMark', botId, named ? { ...row, mark: named } : undefined)
    }
  }
  for (const [botId, mark] of Object.entries(answer.marks ?? {})) {
    const row = bots.getBotOfferRow('botMark', botId)
    const known = row?.account === account ? row.mark : undefined
    // Else it is another Orca profile's, or went on to another computer.
    if (isHere(store, botId) && known === said.marks?.[botId]) {
      bots.saveBotOfferRow('botMark', botId, { account, mark })
    }
  }
}

/** Before the bot may come here again: a list could learn the mark of the stay that begins, and delete the bot
 *  with it. Returns what puts the note back. */
export function dropUnmarkedDeletion({ parts: { bots } }: BotMarkStore, botId: string): () => void {
  const row = bots.getBotOfferRow('botMark', botId)
  if (!row?.deleted || row.mark !== '') {
    return () => {}
  }
  bots.saveBotOfferRow('botMark', botId)
  return () => bots.saveBotOfferRow('botMark', botId, row)
}

const StepAnswer = lazyZodSchema(() =>
  z.object({
    state: z.enum(['open', 'taken', 'cancelled']),
    here: z.boolean(),
    mark: z.string().optional()
  })
)

/** `here`: this computer took the bot. `unreachable`: nobody knows whether the cloud did the step; it can be
 *  sent again. Any other refusal changed nothing. */
type BotMoveAnswer =
  | { state: 'open' | 'taken' | 'cancelled'; here: boolean }
  | { refused: string; moveId?: string }

/** Sends one step of a move, or without one only asks how it stands. Keeps the bot's mark.
 *  Exported for the piece that moves a whole bot. */
export async function stepBotMove(
  cloud: Pick<ConnectorCloud, 'call' | 'signedInAccount'>,
  store: BotMarkStore,
  { botId, moveId }: Pick<BotMoveIdentity, 'botId' | 'moveId'>,
  step?: 'open' | 'take' | 'cancel'
): Promise<BotMoveAnswer> {
  const account = cloud.signedInAccount()
  const result = await cloud.call(
    `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/moves/${moveId}`,
    step && { v: 1, step },
    StepAnswer,
    { method: step ? 'PUT' : 'GET' }
  )
  if (!result.ok) {
    const { status, error, moveId: other } = result
    return (status === 404 || status === 409) && error
      ? { refused: error, ...(other ? { moveId: other } : {}) }
      : { refused: 'unreachable' }
  }
  const { mark, ...answer } = result.value
  if (mark && account && cloud.signedInAccount() === account) {
    store.parts.bots.saveBotOfferRow('botMark', botId, { account, mark })
  }
  return answer
}
