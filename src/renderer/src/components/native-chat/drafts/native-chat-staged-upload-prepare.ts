import {
  setNativeChatStagedUploadState,
  startUploadsForOwner,
  uploadStates
} from './native-chat-staged-uploads'
import type { StagedUploadStore } from './native-chat-staged-uploads'
import { abortError, subscribeStagedUploadPaths } from './native-chat-staged-upload-transfers'
import { abortStagedUploadRequests } from './native-chat-staged-upload-queue'
import * as failure from './native-chat-staged-upload-failure'

export type StagedUploadPrepareControls = { onProgress?: () => void; signal?: AbortSignal }

export async function prepareStagedInputUploads<
  T extends {
    text: string
    attachments?: readonly { path: string; connectionId?: string | null }[]
  }
>(
  current: () => StagedUploadStore,
  input: T,
  paths: readonly string[],
  session: { sessionId: string; runtimeEnvironmentId: string },
  controls?: StagedUploadPrepareControls,
  canAbort?: (path: string) => boolean
): Promise<T> {
  const signal = controls?.signal
  if (signal?.aborted) {
    throw abortError(signal.reason)
  }
  const { resolveNativeChatRuntimeSessionAttachmentOwner } =
    await import('../attachments/uploads/native-chat-attachment-owner')
  const owner = resolveNativeChatRuntimeSessionAttachmentOwner(session)
  if (owner.kind !== 'runtime-session') {
    throw new Error('The chat attachment host is unavailable.')
  }
  const settled = new Set<string>()
  const lastBytes = new Map(
    paths.map((p) => {
      const st = uploadStates.get(p)
      return [p, st?.status === 'uploading' ? st.sentBytes : 0] as const
    })
  )
  let ended = false
  // Subscribed before preparation so byte progress during admission waits resets the watchdog.
  const unsubscribe = controls?.onProgress
    ? subscribeStagedUploadPaths(paths, (p) => {
        const st = !ended && !signal?.aborted ? uploadStates.get(p) : undefined
        if (st?.status === 'uploading' && st.sentBytes > (lastBytes.get(p) ?? 0)) {
          lastBytes.set(p, st.sentBytes)
          controls.onProgress?.()
        }
      })
    : () => {}
  const started = await startUploadsForOwner(
    current,
    owner,
    paths,
    (p) => settled.add(p),
    signal
  ).catch((err) => {
    void ((ended = true), unsubscribe())
    throw err
  })
  if (!started.ok) {
    void ((ended = true), unsubscribe())
    const err = failure.oldHostUploadError(started.notice)
    failure.failPaths(
      current(),
      uploadStates,
      setNativeChatStagedUploadState,
      owner,
      paths,
      started.notice,
      err
    )
    throw err
  }
  const abortNow = () => {
    const isStalled = signal?.reason === 'stalled'
    // Only this preparation's own transfers: a winner flow's request and cache entry stay intact.
    const targets = paths.filter(
      (p) =>
        !settled.has(p) &&
        (started.requests.has(p) || started.adopted.has(p)) &&
        (isStalled || !canAbort || canAbort(p))
    )
    const store = current()
    const ownActive = new Map<string, Set<string>>()
    targets.forEach(
      (p) =>
        void ownActive.set(
          p,
          started.requests.has(p)
            ? new Set([started.requests.get(p)!])
            : new Set(store.activeRequests.get(p) ?? [])
        )
    )
    abortStagedUploadRequests(ownActive, targets)
    targets.forEach((p) => {
      void (
        store.uploads.get(started.key)?.get(p) === started.transfers.get(p) &&
        store.uploads.get(started.key)?.delete(p)
      )
      setNativeChatStagedUploadState(
        p,
        isStalled && store.paths.has(p)
          ? failure.failedState('Upload stalled', store.scope, owner)
          : undefined
      )
    })
    return abortError(signal?.reason)
  }
  if (signal?.aborted) {
    throw abortNow()
  }
  let onAbort: (() => void) | undefined
  try {
    const uploadsPromise = Promise.all(
      paths.map(async (p) => {
        const remote = await started.transfers.get(p)!
        settled.add(p)
        void (!ended && !signal?.aborted && controls?.onProgress?.())
        return [p, remote] as const
      })
    )
    const entries = await (
      signal
        ? new Promise<readonly (readonly [string, string])[]>((resolve, reject) => {
            onAbort = () => reject(abortNow())
            if (signal.aborted) {
              return onAbort()
            }
            signal.addEventListener('abort', onAbort, { once: true })
            void uploadsPromise.then(resolve, reject)
          })
        : uploadsPromise
    ).catch((err) => {
      throw failure.enrichPrepareFailure(err, uploadStates, current().scope, owner, paths)
    })
    return failure.rewriteUploadedStagedInput(input, new Map(entries))
  } finally {
    ended = true
    unsubscribe()
    void (onAbort && signal?.removeEventListener('abort', onAbort))
  }
}
