import { unlistedModelLabel } from '../../../shared/agent-session/options/model-catalog/model-id-label'
import type { ChatModelFallback } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

// In this host's UI language, as the account-switch notes are; a headless host writes English.
const translate = (key: string, english: string, values: Record<string, string>): string =>
  (getRuntimeDesktopSurface().translateNotification ?? englishTranslate)(key, english, values)

/** What the chat shows when Orca moves it off its model at a usage limit. */
export function modelFallbackNotice(
  agent: string,
  fallback: Pick<ChatModelFallback, 'from' | 'to'>
): string {
  return translate(
    'accounts.modelFallbackNotice.movedToFallback',
    'No saved account has room for {{from}}. Continuing on {{to}}; this chat returns to {{from}} when an account has room.',
    { from: unlistedModelLabel(agent, fallback.from), to: unlistedModelLabel(agent, fallback.to) }
  )
}

/** What the chat shows when it is back on its own model. */
export function modelReturnNotice(
  agent: string,
  fallback: Pick<ChatModelFallback, 'from'>
): string {
  return translate(
    'accounts.modelFallbackNotice.returnedToModel',
    'An account has room for {{from}} again. This chat is back on {{from}}.',
    { from: unlistedModelLabel(agent, fallback.from) }
  )
}
