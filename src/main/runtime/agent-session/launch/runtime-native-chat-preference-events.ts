import { botQueueFollowUps } from '../../../../shared/bots/bot-follow-up-behavior'
import { nativeChatQueueFollowUps } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { nativeChatShowsCiResultLines } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { nativeChatClaudeRemoteControl } from '../../../../shared/native-chat/settings/native-chat-claude-remote-control'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type ChatPreferences = {
  readonly botFollowUps?: 'queue' | 'steer'
  readonly nativeChatQueueFollowUps?: unknown
  readonly nativeChatCiResultLines?: unknown
  readonly nativeChatClaudeRemoteControl?: unknown
}

// Resolve defaults so paired clients can distinguish an older host from a reported preference.
export function projectChatPreferences(settings: ChatPreferences) {
  return {
    botFollowUps: botQueueFollowUps(settings) ? ('queue' as const) : ('steer' as const),
    nativeChatQueueFollowUps: nativeChatQueueFollowUps(settings),
    nativeChatCiResultLines: nativeChatShowsCiResultLines(settings),
    // Always present, so a client can tell this host accepts the setting (older hosts omit it).
    nativeChatClaudeRemoteControl: nativeChatClaudeRemoteControl(
      settings.nativeChatClaudeRemoteControl
    )
  }
}

type PushedPreference = {
  resolve: (settings: ChatPreferences) => boolean
  event: (value: boolean) => RuntimeClientEvent
}

// The chat preferences paired clients follow live; each emits only on its own flips.
const PUSHED_PREFERENCES: readonly PushedPreference[] = [
  {
    resolve: botQueueFollowUps,
    event: (queueFollowUps) => ({ type: 'botQueueFollowUpsChanged', queueFollowUps })
  },
  {
    resolve: nativeChatQueueFollowUps,
    event: (queueFollowUps) => ({ type: 'nativeChatQueueFollowUpsChanged', queueFollowUps })
  },
  {
    resolve: nativeChatShowsCiResultLines,
    event: (ciResultLines) => ({ type: 'nativeChatCiResultLinesChanged', ciResultLines })
  }
]

export function publishNativeChatPreferenceChanges(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null,
  emit: (event: RuntimeClientEvent) => void
): void {
  if (!store?.getSettings || !store.onSettingsChanged) {
    return
  }
  const settings = store.getSettings()
  const previous = PUSHED_PREFERENCES.map((preference) => preference.resolve(settings))
  store.onSettingsChanged((_updates, next) => {
    PUSHED_PREFERENCES.forEach((preference, index) => {
      const value = preference.resolve(next)
      if (value !== previous[index]) {
        previous[index] = value
        emit(preference.event(value))
      }
    })
  })
}
