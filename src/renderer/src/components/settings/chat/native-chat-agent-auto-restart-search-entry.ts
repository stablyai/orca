import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

// Own module keeps chat-behavior-search under max-lines.
export const getNativeChatAgentAutoRestartSearchEntry = () => ({
  targetSectionId: 'native-chat-agent-auto-restart',
  title: translate(
    'components.settings.nativeChat.agentAutoRestartTitle',
    'Restart stopped chat agents'
  ),
  description: translate(
    'components.settings.nativeChat.agentAutoRestartCopy',
    "When a chat's agent is killed or crashes, Orca resumes it in the same session with the same settings, up to 3 times in 10 minutes. Never after /exit or Ctrl+C."
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.agentAutoRestartSearchCrash',
      'crash'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.agentAutoRestartSearchMemory',
      'out of memory'
    )
  ]
})
