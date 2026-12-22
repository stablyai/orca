// What a session's saved options become when its bot's launch is edited.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { optionsModelOffers } from '../../../../shared/bots/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { shallowOptionsEqual } from '../../../runtime/agent-session/records/agent-session-record-options'

type Options = Readonly<Record<string, string>>
type SeatRecord = Pick<AgentSessionRecord, 'provider' | 'options' | 'pickedOptions'>

export type LaunchOptionsEdit = {
  options: Options
  previousOptions?: Options
  /** Set for group seats: only these keys follow the bot, except where the room picked a value. */
  seatKeys?: readonly string[]
}

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

function followBotLaunch(
  { provider, options: held = {}, pickedOptions }: SeatRecord,
  bot: Options,
  keys: readonly string[]
): Options {
  const picked = (key: string) => held[key] !== undefined && held[key] === pickedOptions?.[key]
  const next = { ...held }
  const take = (key: string) => {
    if (bot[key] === undefined) {
      delete next[key]
    } else {
      next[key] = bot[key]
    }
  }
  if (keys.includes('model') && !picked('model')) {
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
      ? !picked(key) || !offers(key, held[key])
      : keys.includes(key) &&
        !picked(key) &&
        (!picked('model') || model === bot.model || offers(key, bot[key]))
    if (takes) {
      take(key)
    }
  }
  return next
}

export function computeNextLaunchOptions(
  record: SeatRecord,
  def: { restingOptions: { acceptsKey: (key: string) => boolean } },
  edit: LaunchOptionsEdit
) {
  const { provider, options: previous = {} } = record
  const { options, previousOptions: prevLaunch } = edit.seatKeys
    ? { options: followBotLaunch(record, edit.options, edit.seatKeys), previousOptions: previous }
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
