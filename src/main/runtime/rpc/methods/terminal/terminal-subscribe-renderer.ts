import { getOutputAfterSnapshotSeq } from './terminal-stream-replay'
import type { TerminalOutputChunk } from './terminal-stream-types'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'

const MOBILE_RENDERER_MOUNT_READY_TIMEOUT_MS = 3_000

/** Replacing the mirror is safe only if the buffered bytes bridge the renderer cut to live output. */
export function rendererReplaySuffix(
  seq: number | undefined,
  received: number,
  pending: TerminalOutputChunk[]
): { data: string; seq: number }[] | null {
  if (seq === undefined) {
    return pending.length === 0 && received === 0 ? [] : null
  }
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > received) {
    return null
  }
  const suffix: { data: string; seq: number }[] = []
  let covered = seq
  for (const item of pending) {
    const end = item.meta?.seq
    const length = item.meta?.rawLength
    if (end === undefined || length === undefined || end - length > covered) {
      return null
    }
    if (end <= covered) {
      continue
    }
    const output = getOutputAfterSnapshotSeq(item, covered)
    if (!output) {
      return null
    }
    suffix.push({ data: output.data, seq: end })
    covered = end
  }
  return covered === received ? suffix : null
}

export async function waitForMobileRenderer(
  args: TerminalSubscriptionArgs,
  state: TerminalSubscribeBinaryState
): Promise<boolean> {
  const {
    runtime,
    ptyId,
    serializerGenerationBeforeMobileFit,
    registration: { signal }
  } = args
  // Idle PTYs emit no later bytes; wait for evidence this remount settled before replay.
  const mountWaitController = new AbortController()
  const abortMountWait = (): void => mountWaitController.abort()
  state.abortRendererMountWait = abortMountWait
  if (signal.aborted) {
    abortMountWait()
  } else {
    signal.addEventListener('abort', abortMountWait, { once: true })
  }
  const rendererReadyPromise = runtime
    .waitForRendererTerminalSerializer(
      ptyId,
      serializerGenerationBeforeMobileFit,
      undefined,
      mountWaitController.signal
    )
    .catch(() => false)
  const finishMountWait = (): void => {
    signal.removeEventListener('abort', abortMountWait)
    if (state.abortRendererMountWait === abortMountWait) {
      state.abortRendererMountWait = () => {}
    }
  }
  void rendererReadyPromise.then(finishMountWait, finishMountWait)
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  const initialDeadline = new Promise<boolean>((resolve) => {
    deadlineTimer = setTimeout(() => resolve(false), MOBILE_RENDERER_MOUNT_READY_TIMEOUT_MS)
    if (typeof deadlineTimer.unref === 'function') {
      deadlineTimer.unref()
    }
  })
  const rendererReady = await Promise.race([rendererReadyPromise, initialDeadline])
  if (deadlineTimer) {
    clearTimeout(deadlineTimer)
  }
  if (!rendererReady) {
    // Observe after the bounded initial response too, so an idle PTY can recover without output.
    state.lateRendererReadyPromise = rendererReadyPromise
  }

  return rendererReady
}
