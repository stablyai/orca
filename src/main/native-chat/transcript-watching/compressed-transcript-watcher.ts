import { basename, dirname } from 'node:path'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { rolloutTwinPath } from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { preferredRolloutTwinSwitch } from '../transcript-discovery/codex-transcript-path-resolution'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../../filesystem/directory-entry-watch'
import { parseSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import { observeWslTranscriptRunningState } from '../transcript-filesystem/wsl-transcript-running-observer'
import { isWslTranscriptWatcherPath } from '../transcript-filesystem/wsl-transcript-watcher-running-guard'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from './transcript-watch-contract'
import { installTranscriptWatcher } from './transcript-watch-engine'
import type { NativeChatLineDecoder } from '../transcript-tail-reader'

const [TWIN_FALLBACK_MIN_MS, TWIN_FALLBACK_MAX_MS] = [5_000, 30_000]

function observeLocalTwinDirectory(filePath: string, onChange: () => Promise<void>): () => void {
  let watcher: DirectoryEntryWatch | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let [stopped, delay] = [false, 0]
  const arm = (ms: number, fn: () => void) => {
    timer = setTimeout(() => ((timer = undefined), fn()), ms)
    timer.unref?.()
  }
  const fallback = (reset = false) => {
    if (stopped || (reset && delay > 0)) {
      return
    }
    if (reset) {
      watcher?.close()
      clearTimeout(timer)
      ;[watcher, timer] = [null, undefined]
    }
    delay = delay ? Math.min(delay * 2, TWIN_FALLBACK_MAX_MS) : TWIN_FALLBACK_MIN_MS
    arm(delay, () => void onChange().finally(() => fallback()))
  }
  watcher = watchDirectoryEntries(
    dirname(filePath),
    [basename(filePath), basename(rolloutTwinPath(filePath))],
    () => {
      if (!timer && delay === 0) {
        arm(50, () => void onChange())
      }
    },
    () => fallback(true)
  )
  // The caller's first check may beat the registration: check again once watched.
  void watcher.ready.then(() => !stopped && watcher && void onChange())
  return () => ((stopped = true), clearTimeout(timer), watcher?.close())
}

/** Watches a `.jsonl.zst` rollout, promoting to `.jsonl` on restore and demoting back on re-compression. */
export async function installCompressedTranscriptWatcher(
  filePath: string,
  decode: (line: string, fallbackId: string) => NativeChatMessage | null,
  args: SubscribeNativeChatTranscriptArgs,
  signal?: AbortSignal,
  deps: { observeTwinCheck?: (check: () => Promise<void>) => () => void } = {},
  createSnapshotDecode?: () => NativeChatLineDecoder
): Promise<NativeChatTranscriptSubscription | null> {
  const isWsl = isWslTranscriptWatcherPath(filePath)
  const isSsh = Boolean(parseSshTranscriptPath(filePath))
  let [closed, pendingCheck, activePath] = [false, false, filePath]
  let inFlight: Promise<void> | null = null
  let current = await installTranscriptWatcher(filePath, decode, args, signal, createSnapshotDecode)
  if (signal?.aborted || !current) {
    current?.unsubscribe()
    signal?.throwIfAborted()
    return null
  }
  const abort = new AbortController()
  const switchTwinOnce = async () => {
    const nextPath = await preferredRolloutTwinSwitch(activePath, isWsl, abort.signal)
    if (!nextPath || closed) {
      return
    }
    const nextArgs: SubscribeNativeChatTranscriptArgs = { ...args, filePath: nextPath }
    if (args.onReplace || args.onInitialSnapshot) {
      nextArgs.onInitialSnapshot = (m, h, b, e, lc) =>
        !e && args.onReplace
          ? args.onReplace(m, h, b, lc)
          : args.onInitialSnapshot?.(m, h, b, e, lc)
    }
    const next = await installTranscriptWatcher(
      nextPath,
      decode,
      nextArgs,
      abort.signal,
      createSnapshotDecode
    )
    if (!next || closed) {
      next?.unsubscribe()
      return
    }
    activePath = nextPath
    current?.unsubscribe()
    current = next
  }
  const checkTwin = (): Promise<void> => {
    if (closed) {
      return Promise.resolve()
    }
    if (inFlight) {
      return ((pendingCheck = true), inFlight)
    }
    return (inFlight = (async () => {
      try {
        do {
          pendingCheck = false
          await switchTwinOnce().catch(() => {})
        } while (pendingCheck && !closed)
      } finally {
        inFlight = null
      }
    })())
  }
  const stopTwin = deps.observeTwinCheck
    ? deps.observeTwinCheck(checkTwin)
    : isWsl
      ? observeWslTranscriptRunningState(filePath, checkTwin, () => {})
      : isSsh
        ? () => {}
        : observeLocalTwinDirectory(filePath, checkTwin)
  if (!isSsh) {
    void checkTwin()
  }
  return {
    watching: current.watching,
    unsubscribe: () => {
      if (!closed) {
        closed = true
        stopTwin()
        abort.abort()
        current?.unsubscribe()
        current = null
      }
    }
  }
}
