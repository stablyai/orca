// Spots the Google app key landing in a folder (Downloads), for a key downloaded in the person's own
// browser. Browsers write under a temporary name and rename when done, so the final
// client_secret_*.json name appearing means the file is whole.
import { watch } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { GOOGLE_CLIENT_FILE_MAX_BYTES } from '../../shared/google/google-client-config'
import type {
  GoogleSetupFileResult,
  GoogleSetupFoundKey
} from '../../shared/google/google-setup-ipc-types'
import { parseGoogleClientFile } from './google-client-file'
import { watchedDirectoryDeletionCheck } from '../../shared/file-watch/windows-deleted-directory-watch'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

// Google names the key client_secret_<id>.json; a repeat download adds " (1)" before .json.
export const GOOGLE_KEY_FILE_NAME = /^client_secret_.+\.json$/
// A file older than the watch is a key from an earlier setup, not this one.
const CLOCK_SLACK_MS = 2_000
const MAX_SEEN_FILES = 128
const MAX_QUEUED_DELIVERIES = 8
const MAX_DEFERRED_FILES = 16

export type GoogleSetupKeyFileResult =
  | { ok: true; text: string; filePath: string; fileStamp: string }
  | { ok: false; message: string; unwatchable?: true }

export function googleKeyFileStamp(info: {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`
}

function unwatchableDownloadsMessage(): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return translate(
    'bots.google.setup.unwatchableDownloads',
    "Orca can't watch your Downloads folder. Add the file instead."
  )
}

function stoppedWatchingMessage(): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return translate('bots.google.setup.stoppedWatching', 'Stopped watching Downloads.')
}

/** Watches a folder continuously for new key files until `signal` aborts or `onFile` returns true. */
export function observeFolderForGoogleKeyFiles(
  folder: string,
  signal: AbortSignal,
  onFile: (result: GoogleSetupKeyFileResult) => Promise<boolean>
): () => void {
  const since = Date.now() - CLOCK_SLACK_MS
  const seen = new Set<string>()
  const deferred = new Set<string>()
  let closed = false
  let queued = 0
  let queue: Promise<void> = Promise.resolve()
  let watcher: ReturnType<typeof watch> | null = null
  const close = (): void => {
    if (!closed) {
      closed = true
      signal.removeEventListener('abort', close)
      watcher?.close()
      watcher = null
      seen.clear()
      deferred.clear()
    }
  }
  const rememberSeen = (stamp: string): void => {
    seen.add(stamp)
    if (seen.size > MAX_SEEN_FILES) {
      seen.delete(seen.values().next().value!)
    }
  }
  const deferName = (name: string): void => {
    if (deferred.size < MAX_DEFERRED_FILES) {
      deferred.add(name)
    }
  }
  const drainDeferred = (): void => {
    if (closed || signal.aborted || queued >= MAX_QUEUED_DELIVERIES || deferred.size === 0) {
      return
    }
    const nextName = deferred.values().next().value
    if (nextName === undefined) {
      return
    }
    deferred.delete(nextName)
    void check(nextName)
      .catch(() => {})
      .then(() => {
        if (!closed && !signal.aborted && queued < MAX_QUEUED_DELIVERIES && deferred.size > 0) {
          drainDeferred()
        }
      })
  }
  const deliver = (result: GoogleSetupKeyFileResult): boolean => {
    const isUnwatchable = !result.ok && result.unwatchable === true
    if (closed || signal.aborted || (!isUnwatchable && queued >= MAX_QUEUED_DELIVERIES)) {
      return false
    }
    queued += 1
    queue = queue.then(async () => {
      queued -= 1
      if (!closed && !signal.aborted && (await onFile(result).catch(() => false))) {
        close()
      } else {
        drainDeferred()
      }
    })
    return true
  }
  const check = async (name: string): Promise<void> => {
    if (closed || signal.aborted || !GOOGLE_KEY_FILE_NAME.test(name)) {
      return
    }
    if (queued >= MAX_QUEUED_DELIVERIES) {
      return deferName(name)
    }
    const file = join(folder, name)
    const info = await stat(file).catch(() => null)
    if (!info?.isFile() || info.mtimeMs < since || closed || signal.aborted) {
      return
    }
    const stamp = googleKeyFileStamp(info)
    if (seen.has(stamp)) {
      return
    }
    if (info.size > GOOGLE_CLIENT_FILE_MAX_BYTES) {
      const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
      const msg = translate(
        'bots.google.setup.teamFileTooLarge',
        "This file is too large to be your team's Google app file."
      )
      if (deliver({ ok: false, message: msg })) {
        rememberSeen(stamp)
      } else {
        deferName(name)
      }
      return
    }
    const text = await readFile(file, 'utf8').catch(() => null)
    const after = text === null ? null : await stat(file).catch(() => null)
    if (
      text === null ||
      !after?.isFile() ||
      googleKeyFileStamp(after) !== stamp ||
      closed ||
      signal.aborted
    ) {
      return
    }
    if (deliver({ ok: true, text, filePath: file, fileStamp: stamp })) {
      rememberSeen(stamp)
    } else {
      deferName(name)
    }
  }
  if (signal.aborted) {
    return close
  }
  signal.addEventListener('abort', close, { once: true })
  const isFolderDeleted = watchedDirectoryDeletionCheck(folder)
  const failUnwatchable = (): void => {
    watcher?.close()
    watcher = null
    deliver({ ok: false, message: unwatchableDownloadsMessage(), unwatchable: true })
  }
  try {
    watcher = watch(folder, (kind, name) => {
      if (isFolderDeleted(kind, name)) {
        failUnwatchable()
      } else if (name) {
        void check(String(name)).catch(() => {})
      }
    })
    watcher.on('error', failUnwatchable)
  } catch {
    failUnwatchable()
  }
  return close
}

/** Resolves with the first new key file's text, or why not; `signal` stops the watch. */
export function watchFolderForGoogleKey(
  folder: string,
  signal: AbortSignal
): Promise<GoogleSetupFileResult> {
  if (signal.aborted) {
    return Promise.resolve({ ok: false, message: stoppedWatchingMessage(), stopped: true })
  }
  return new Promise((resolve) => {
    let settled = false
    const settle = (result: GoogleSetupFileResult): void => {
      if (!settled) {
        settled = true
        signal.removeEventListener('abort', onAbort)
        stop()
        resolve(result)
      }
    }
    const onAbort = (): void =>
      settle({ ok: false, message: stoppedWatchingMessage(), stopped: true })
    signal.addEventListener('abort', onAbort, { once: true })
    const stop = observeFolderForGoogleKeyFiles(folder, signal, async (result) => {
      settle(result.ok ? { ok: true, text: result.text } : result)
      return true
    })
  })
}

/**
 * The newest Desktop app key in the folder modified since `since`, for the project when one is
 * given. For a key the watch missed; the file stays where it is.
 */
export async function findGoogleKeyInFolder(
  folder: string,
  args: { since: number; projectId?: string }
): Promise<GoogleSetupFoundKey | null> {
  const names = (await readdir(folder).catch(() => [])).filter((name) =>
    GOOGLE_KEY_FILE_NAME.test(name)
  )
  const candidates = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(folder, name)).catch(() => null)
      return info?.isFile() &&
        info.mtimeMs >= args.since - CLOCK_SLACK_MS &&
        info.size <= GOOGLE_CLIENT_FILE_MAX_BYTES
        ? { name, modifiedAt: info.mtimeMs }
        : null
    })
  )
  const newestFirst = candidates
    .filter((entry) => entry !== null)
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
  for (const entry of newestFirst) {
    const text = await readFile(join(folder, entry.name), 'utf8').catch(() => null)
    const parsed = text === null ? null : parseGoogleClientFile(text)
    if (text !== null && parsed?.ok && (!args.projectId || parsed.projectId === args.projectId)) {
      return { name: entry.name, text, modifiedAt: entry.modifiedAt }
    }
  }
  return null
}
