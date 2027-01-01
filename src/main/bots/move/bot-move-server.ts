// What this computer and Orca Cloud say to each other about bots that move. The cloud gives such a bot a mark,
// new each time it goes to a computer, and that one sends it with every list: a list without it says nothing
// about the bot. Once a bot has a mark, only the word "deleted" deletes it there.
import { z } from 'zod'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type BotMarkStore = Pick<RuntimeStore, 'getBots'> &
  StorePartsPick<{ bots: 'getBotOfferRow' | 'saveBotOfferRow' | 'getBotMarks' | 'hasBotId' }>

/** By bot. `deleted`: the marks of those a person deleted here, until the cloud knows. */
export type BotMarksSaid = {
  marks?: Record<string, string>
  deleted?: Record<string, string>
}

const isHere = (store: BotMarkStore, botId: string) =>
  store.getBots().some(({ id }) => id === botId)

/** What the next list says beside its bots. Another account's cloud gave none of these marks. */
export function botMarksSaid(store: BotMarkStore, account: string): BotMarksSaid {
  const rows = store.parts.bots.getBotMarks().filter(([, row]) => row.account === account)
  const marks = rows.flatMap(([id, row]) => (isHere(store, id) ? [[id, row.mark]] : []))
  // One that this version can't read is still here.
  const deleted = rows.flatMap(([id, row]) =>
    row.deleted && !store.parts.bots.hasBotId(id) ? [[id, row.mark]] : []
  )
  return {
    ...(marks.length ? { marks: Object.fromEntries(marks) } : {}),
    ...(deleted.length ? { deleted: Object.fromEntries(deleted) } : {})
  }
}

/** The answer to a list. `named`: the marks that the list had wrong or left out; absent from a cloud that
 *  read none of what was said, so a deletion is said again. */
export function botMarksHeard(
  store: BotMarkStore,
  account: string,
  said: BotMarksSaid,
  named?: Readonly<Record<string, string>>
): void {
  const { bots } = store.parts
  for (const [botId, mark] of Object.entries((named && said.deleted) ?? {})) {
    const row = bots.getBotOfferRow('botMark', botId)
    if (row?.deleted && row.account === account && row.mark === mark) {
      // Done, or the bot has gone to another computer since and isn't this one's to delete.
      bots.saveBotOfferRow('botMark', botId)
    }
  }
  for (const [botId, mark] of Object.entries(named ?? {})) {
    // Else it is another Orca profile's, or went on to another computer.
    if (isHere(store, botId)) {
      bots.saveBotOfferRow('botMark', botId, { account, mark })
    }
  }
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
