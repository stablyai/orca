import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import type { SubscribeNativeChatTranscriptArgs } from './transcript-watch-contract'

type InitialSnapshotCallback = NonNullable<SubscribeNativeChatTranscriptArgs['onInitialSnapshot']>

export function defaultTranscriptUnavailableMessage(): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return translate('components.native-chat.transcript.unavailable', 'Transcript unavailable')
}

export function emitTranscriptUnavailableSnapshot(
  onInitialSnapshot: InitialSnapshotCallback | undefined,
  message = defaultTranscriptUnavailableMessage()
): boolean {
  if (!onInitialSnapshot) {
    return false
  }
  onInitialSnapshot([], false, 0, message)
  return true
}
