// What a session's saved options become when its bot's launch is edited.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { seatOptionsAfterLaunchEdit } from '../../../../shared/bots/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { shallowOptionsEqual } from '../../../runtime/agent-session/records/agent-session-record-options'

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

export type LaunchOptionsEdit = {
  options: Readonly<Record<string, string>>
  previousOptions?: Readonly<Record<string, string>>
  /** Set for group seats: only these keys follow the bot, or its whole launch when `model` is one. */
  editedKeys?: readonly string[]
}

export function computeNextLaunchOptions(
  { options: previous = {}, provider, serviceTierFromMemory }: AgentSessionRecord,
  def: { restingOptions: { acceptsKey: (key: string) => boolean } },
  { options: botOptions, previousOptions: prevLaunch, editedKeys }: LaunchOptionsEdit
) {
  const options = editedKeys
    ? seatOptionsAfterLaunchEdit(provider, previous, botOptions, editedKeys)
    : botOptions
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
  // An explicit bot speed owns the tier even if it matches the recalled value.
  const clearRememberedServiceTier =
    serviceTierFromMemory === true &&
    (nextOptions.serviceTier !== previous.serviceTier ||
      (botOptions.serviceTier === nextOptions.serviceTier &&
        (!editedKeys || editedKeys.includes('model') || editedKeys.includes('serviceTier'))))
  return !clearRememberedServiceTier && shallowOptionsEqual(previous, nextOptions)
    ? null
    : { nextOptions, clearedKeys, fastHandledInPlace, clearRememberedServiceTier }
}
