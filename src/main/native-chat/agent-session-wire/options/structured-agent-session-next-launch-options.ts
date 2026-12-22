// What a session's saved options become when its bot's launch is edited.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { optionsModelOffers } from '../../../../shared/bots/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { shallowOptionsEqual } from '../../../runtime/agent-session/records/agent-session-record-options'

type Options = Readonly<Record<string, string>>
type SeatRecord = Pick<AgentSessionRecord, 'provider' | 'options' | 'pickedOptions'>

/** One save of a bot's launch, as its group seats follow it. */
export type LaunchSeatEdit = {
  /** What the bot itself had saved before; absent keys left the seat on the agent's default. */
  saved: Options
  /** The keys the save changed. */
  changed: readonly string[]
  /** What a new seat starts on after it. */
  options: Options
}

export type LaunchOptionsEdit = {
  options: Options
  previousOptions?: Options
  /** Set for group seats, which keep what was picked in the room; oldest save first. */
  seatEdits?: readonly LaunchSeatEdit[]
}

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

/** The seat's options after `edits`: a changed key moves unless the room picked another value, and a
 *  seat whose model moves keeps the picks its new model offers. */
function followSeatEdits(
  { provider, options = {}, pickedOptions }: SeatRecord,
  edits: readonly LaunchSeatEdit[]
): Options {
  let held = options
  for (const { saved, changed, options: bot } of edits) {
    // A value neither saved nor picked is what the agent's default ran, or an edit the seat missed.
    const follows = (key: string) =>
      held[key] === undefined || held[key] === saved[key] || held[key] !== pickedOptions?.[key]
    const next = { ...held }
    const take = (key: string) => {
      if (bot[key] === undefined) {
        delete next[key]
      } else {
        next[key] = bot[key]
      }
    }
    const onBotModel = follows('model')
    // A seat left on an older saved model catches up on any edit, before it takes that model's effort.
    if (onBotModel && (changed.includes('model') || saved.model !== undefined)) {
      take('model')
    }
    const { model } = next
    const moved = model !== held.model
    const offers = (key: string, value: string | undefined) =>
      value === undefined ||
      model === undefined ||
      key in optionsModelOffers(provider, model, { [key]: value })
    for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
      if (key === 'model') {
        continue
      }
      const takes = moved
        ? follows(key) || !offers(key, held[key])
        : changed.includes(key) &&
          follows(key) &&
          (onBotModel || model === bot.model || offers(key, bot[key]))
      if (takes) {
        take(key)
      }
    }
    held = next
  }
  return held
}

export function computeNextLaunchOptions(
  record: SeatRecord,
  def: { restingOptions: { acceptsKey: (key: string) => boolean } },
  edit: LaunchOptionsEdit
) {
  const { provider, options: previous = {} } = record
  const { options, previousOptions: prevLaunch } = edit.seatEdits
    ? { options: followSeatEdits(record, edit.seatEdits), previousOptions: previous }
    : edit
  const accepts = (key: string) => def.restingOptions.acceptsKey(key)
  const nextModel = options.model !== undefined && accepts('model') ? options.model : undefined
  const modelCleared = prevLaunch?.model !== undefined && nextModel === undefined
  const modelChanged = nextModel !== undefined && nextModel !== previous.model
  const nextOptions = Object.fromEntries(
    Object.entries(previous).filter(([key]) => !LAUNCH_SEED_KEY_SET.has(key))
  )
  const clearedKeys: string[] = []
  const fastHandledInPlace = unpickedFastModeIsOff(provider) && accepts('fastMode')
  for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
    const next = options[key] !== undefined && accepts(key) ? options[key] : undefined
    const wasPinned = prevLaunch ? prevLaunch[key] !== undefined : previous[key] !== undefined
    if (next !== undefined) {
      nextOptions[key] = next
    } else if (wasPinned || (key !== 'model' && (modelCleared || modelChanged))) {
      if (previous[key] !== undefined && !(key === 'fastMode' && fastHandledInPlace)) {
        clearedKeys.push(key)
      }
    } else if (previous[key] !== undefined) {
      nextOptions[key] = previous[key]
    }
  }
  return shallowOptionsEqual(previous, nextOptions)
    ? null
    : { nextOptions, clearedKeys, fastHandledInPlace }
}
