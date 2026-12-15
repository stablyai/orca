// Failed staged-upload states. The host-aware half loads lazily: it reads the store, which statically imports the staged uploads.
import type * as HostWait from './native-chat-staged-upload-host-wait'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatStagedUploadState } from './native-chat-staged-uploads'

let hostWait: typeof HostWait | null = null
const hostAnswered = new WeakSet<object>()

/** Loads the host-aware half; until it loads, failures stay plain (manual Retry only). */
export async function loadNativeChatStagedUploadHostWait(): Promise<void> {
  hostWait ??= await import('./native-chat-staged-upload-host-wait').catch(() => null)
}

/** A refusal the host itself gave (a skipped file, an old server), which no reconnect fixes. */
export function hostAnsweredUploadError(message: string): Error {
  const err = new Error(message)
  hostAnswered.add(err)
  return err
}

/** `cause`: the error behind it; only a host that never answered retries on reconnect. */
export function failedState(
  reason: string,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  cause?: unknown
): NativeChatStagedUploadState {
  const answered = typeof cause === 'object' && cause !== null && hostAnswered.has(cause)
  return hostWait && !answered
    ? hostWait.failedNativeChatStagedUpload(reason, scope, owner)
    : { status: 'failed', reason, scope, owner }
}

/** Re-syncs the regain watches when a path enters or leaves waiting on its host. */
export function syncHostWatches(
  prev: NativeChatStagedUploadState | undefined,
  next: NativeChatStagedUploadState | undefined,
  ...args: Parameters<typeof HostWait.syncNativeChatStagedUploadHostWatches>
): void {
  if ([prev, next].some((st) => st?.status === 'failed' && st.unreachable)) {
    hostWait?.syncNativeChatStagedUploadHostWatches(...args)
  }
}
