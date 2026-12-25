// What a session's saved options become when its bot's launch is edited.
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { seatOptionsAfterLaunchEdit } from '../../../../shared/bots/chats/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  codexThreadKeepsModel,
  shallowOptionsEqual
} from '../../../runtime/agent-session/records/agent-session-record-options'

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

export type LaunchOptionsEdit = {
  options: Readonly<Record<string, string>>
  previousOptions?: Readonly<Record<string, string>>
  /** Set for group seats: only these keys follow the bot, or its whole launch when `model` is one. */
  editedKeys?: readonly string[]
}

export function computeNextLaunchOptions(
  record: AgentSessionRecord,
  def: { restingOptions: { acceptsKey: (key: string) => boolean } },
  { options: botOptions, previousOptions: prevLaunch, editedKeys }: LaunchOptionsEdit
) {
  const { provider } = record
  const previous = record.options ?? {}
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
  // A chat whose thread is on another provider keeps its whole setup; the bot's new chats take this one.
  return shallowOptionsEqual(previous, nextOptions) ||
    codexThreadKeepsModel(record, nextOptions.model)
    ? null
    : { nextOptions, clearedKeys, fastHandledInPlace }
}
