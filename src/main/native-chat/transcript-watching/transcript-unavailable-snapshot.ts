import type { SubscribeNativeChatTranscriptArgs } from './transcript-watch-contract'
import { HOST_COPY } from '../../../shared/host-copy/host-copy'

type InitialSnapshotCallback = NonNullable<SubscribeNativeChatTranscriptArgs['onInitialSnapshot']>

export function emitTranscriptUnavailableSnapshot(
  onInitialSnapshot: InitialSnapshotCallback | undefined,
  message: string = HOST_COPY.transcriptUnavailable
): boolean {
  if (!onInitialSnapshot) {
    return false
  }
  onInitialSnapshot([], false, 0, message)
  return true
}
