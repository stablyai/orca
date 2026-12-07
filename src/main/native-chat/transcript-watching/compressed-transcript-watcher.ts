import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { rolloutTwinPath } from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { preferredRolloutTwinSwitch } from '../transcript-discovery/codex-transcript-path-resolution'
import { parseSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import { observeWslTranscriptRunningState } from '../transcript-filesystem/wsl-transcript-running-observer'
import { isWslTranscriptWatcherPath } from '../transcript-filesystem/wsl-transcript-watcher-running-guard'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from './transcript-watch-contract'
import { installTranscriptWatcher } from './transcript-watch-engine'

const [TWIN_FALLBACK_MIN_MS, TWIN_FALLBACK_MAX_MS] = [5_000, 30_000]

function observeLocalTwinDirectory(filePath: string, onChange: () => Promise<void>): () => void {
  const names = new Set([filePath, rolloutTwinPath(filePath)].map((p) => basename(p).toLowerCase()))
  let watcher: FSWatcher | null = null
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
      watcher = null
      clearTimeout(timer)
      timer = undefined
    }
    delay = delay ? Math.min(delay * 2, TWIN_FALLBACK_MAX_MS) : TWIN_FALLBACK_MIN_MS
    arm(delay, () => void onChange().finally(() => fallback()))
  }
  try {
    watcher = watch(dirname(filePath), { persistent: false }, (_e, file) => {
      if (!timer && delay === 0 && (!file || names.has(String(file).toLowerCase()))) {
        arm(50, () => void onChange())
      }
    })
    watcher.on('error', () => fallback(true))
  } catch {
    fallback(true)
  }
  return () => {
    stopped = true
    clearTimeout(timer)
    watcher?.close()
  }
}

/** Watches a `.jsonl.zst` rollout, promoting to `.jsonl` on restore and demoting back on re-compression. */
export async function installCompressedTranscriptWatcher(
  filePath: string,
  decode: (line: string, fallbackId: string) => NativeChatMessage | null,
  args: SubscribeNativeChatTranscriptArgs,
  signal?: AbortSignal,
  deps: { observeTwinCheck?: (check: () => Promise<void>) => () => void } = {}
): Promise<NativeChatTranscriptSubscription | null> {
  const isWsl = isWslTranscriptWatcherPath(filePath)
  let [closed, switching, activePath] = [false, false, filePath]
  let current = await installTranscriptWatcher(filePath, decode, args, signal)
  if (signal?.aborted || !current) {
    current?.unsubscribe()
    signal?.throwIfAborted()
    return null
  }
  const abort = new AbortController()
  const checkTwin = async () => {
    if (closed || switching) {
      return
    }
    switching = true
    try {
      const nextPath = await preferredRolloutTwinSwitch(activePath, isWsl, abort.signal)
      if (!nextPath || closed) {
        return
      }
      const nextArgs: SubscribeNativeChatTranscriptArgs = {
        ...args,
        filePath: nextPath,
        onInitialSnapshot: (m, h, b, e, lc) =>
          !e && args.onReplace
            ? args.onReplace(m, h, b, lc)
            : args.onInitialSnapshot?.(m, h, b, e, lc)
      }
      const next = await installTranscriptWatcher(nextPath, decode, nextArgs, abort.signal)
      if (!next || closed) {
        next?.unsubscribe()
        return
      }
      activePath = nextPath
      current?.unsubscribe()
      current = next
    } catch {
      // Retry on the next twin event.
    } finally {
      switching = false
    }
  }
  const stopTwin = deps.observeTwinCheck
    ? deps.observeTwinCheck(checkTwin)
    : isWsl
      ? observeWslTranscriptRunningState(filePath, checkTwin, () => {})
      : parseSshTranscriptPath(filePath)
        ? () => {}
        : observeLocalTwinDirectory(filePath, checkTwin)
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
