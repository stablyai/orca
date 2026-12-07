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

function observeLocalTwinDirectory(filePath: string, onChange: () => void): () => void {
  const names = new Set([filePath, rolloutTwinPath(filePath)].map((p) => basename(p).toLowerCase()))
  let watcher: FSWatcher | null = null
  let debounce: ReturnType<typeof setTimeout> | null = null
  try {
    watcher = watch(dirname(filePath), { persistent: false }, (_event, filename) => {
      if (debounce || (filename && !names.has(String(filename).toLowerCase()))) {
        return
      }
      debounce = setTimeout(() => {
        debounce = null
        onChange()
      }, 50)
      debounce.unref?.()
    })
    watcher.on('error', () => watcher?.close())
  } catch {
    return () => {}
  }
  return () => {
    if (debounce) {
      clearTimeout(debounce)
    }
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
  let closed = false
  let switching = false
  let activePath = filePath
  let current = await installTranscriptWatcher(filePath, decode, args, signal)
  if (signal?.aborted) {
    current?.unsubscribe()
    signal.throwIfAborted()
  }
  if (!current) {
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
        onInitialSnapshot: (msgs, hasMore, beforeOffset, err, lc) =>
          !err && args.onReplace
            ? args.onReplace(msgs, hasMore, beforeOffset, lc)
            : args.onInitialSnapshot?.(msgs, hasMore, beforeOffset, err, lc)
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
        : observeLocalTwinDirectory(filePath, () => void checkTwin())
  return {
    watching: current.watching,
    unsubscribe: () => {
      if (closed) {
        return
      }
      closed = true
      stopTwin()
      abort.abort()
      current?.unsubscribe()
      current = null
    }
  }
}
