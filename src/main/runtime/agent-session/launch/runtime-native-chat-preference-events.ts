import type { BotWorkChoiceDefaults } from '#shared/bots/settings/bot-work-choices'
import { botQueueFollowUps } from '../../../../shared/bots/settings/bot-follow-up-behavior'
import { nativeChatQueueFollowUps } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  nativeChatLinksBareGitHubReferences,
  nativeChatShowsCiResultLines
} from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type ChatPreferences = BotWorkChoiceDefaults & {
  readonly botFollowUps?: 'queue' | 'steer'
  readonly nativeChatQueueFollowUps?: unknown
  readonly nativeChatCiResultLines?: unknown
  readonly nativeChatLinkBareGitHubReferences?: unknown
}

// Resolve defaults so paired clients can distinguish an older host from a reported preference.
export function projectChatPreferences(settings: ChatPreferences) {
  return {
    botFollowUps: botQueueFollowUps(settings) ? ('queue' as const) : ('steer' as const),
    botCodeWork: settings.botCodeWork,
    botQuestions: settings.botQuestions,
    nativeChatQueueFollowUps: nativeChatQueueFollowUps(settings),
    nativeChatCiResultLines: nativeChatShowsCiResultLines(settings),
    // Phones follow this desktop's choice; absence from older hosts means on.
    nativeChatLinkBareGitHubReferences: nativeChatLinksBareGitHubReferences(settings)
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
