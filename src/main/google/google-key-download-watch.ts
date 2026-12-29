// Spots the Google app key landing in a folder (Downloads), for a key downloaded in the person's own
// browser. Browsers write under a temporary name and rename when done, so the final
// client_secret_*.json name appearing means the file is whole.
import type { Stats } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { GOOGLE_CLIENT_FILE_MAX_BYTES } from '#shared/google/google-client-config'
import type {
  GoogleSetupFileResult,
  GoogleSetupFoundKey
} from '#shared/google/google-setup-ipc-types'
import { parseGoogleClientFile } from './google-client-file'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

// Google names the key client_secret_<id>.json; a repeat download adds " (1)" before .json.
export const GOOGLE_KEY_FILE_NAME = /^client_secret_.+\.json$/
const POLL_MS = 1_000
const CLOCK_SLACK_MS = 2_000

export type GoogleSetupKeyFileResult =
  | { ok: true; text: string; filePath: string; fileStamp: string; modifiedAt?: number }
  | { ok: false; message: string; unwatchable?: true; modifiedAt?: number }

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

async function readKeyFile(
  filePath: string,
  size: number,
  fileStamp: string
): Promise<GoogleSetupKeyFileResult | null> {
  if (size > GOOGLE_CLIENT_FILE_MAX_BYTES) {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    const message = translate(
      'bots.google.setup.teamFileTooLarge',
      "This file is too large to be your team's Google app file."
    )
    return { ok: false, message }
  }
  const text = await readFile(filePath, 'utf8').catch(() => null)
  const after = await stat(filePath).catch(() => null)
  return text !== null && after?.isFile() && googleKeyFileStamp(after) === fileStamp
    ? { ok: true, text, filePath, fileStamp }
    : null
}

/** Looks for key files modified since `since` and not in `seen`, oldest first, until `signal` aborts or `onFile` returns true. */
export async function observeFolderForGoogleKeyFiles(
  folder: string,
  signal: AbortSignal,
  onFile: (result: GoogleSetupKeyFileResult) => Promise<boolean>,
  since = Date.now(),
  seen = new Set<string>()
): Promise<void> {
  const deliver = (result: GoogleSetupKeyFileResult) => onFile(result).catch(() => false)
  for (let isFirstLook = true; !signal.aborted; isFirstLook = false) {
    let names: string[] = []
    try {
      names = await readdir(folder)
    } catch (error) {
      // A folder that could be read before is asked again, unless it is gone.
      if (!signal.aborted && (isFirstLook || isDefinitiveAbsence(error))) {
        await deliver({ ok: false, message: unwatchableDownloadsMessage(), unwatchable: true })
        return
      }
    }
    const fresh: { file: string; info: Stats; stamp: string }[] = []
    for (const name of names.filter((entry) => GOOGLE_KEY_FILE_NAME.test(entry))) {
      if (signal.aborted) {
        return
      }
      const file = join(folder, name)
      const info = await stat(file).catch(() => null)
      const stamp = info?.isFile() ? googleKeyFileStamp(info) : null
      if (info && stamp && isFirstLook && info.mtimeMs > Date.now()) {
        // An old key from a wrong clock, not a download from the future.
        seen.add(stamp)
      }
      // Some drives cut file times to 1 or 2 whole seconds, which puts a new key before the wait.
      const slack = info && info.mtimeMs % 1_000 === 0 ? CLOCK_SLACK_MS : 0
      if (info && stamp && info.mtimeMs >= since - slack && !seen.has(stamp)) {
        fresh.push({ file, info, stamp })
      }
    }
    for (const { file, info, stamp } of fresh.sort((a, b) => a.info.mtimeMs - b.info.mtimeMs)) {
      if (signal.aborted) {
        return
      }
      const result = await readKeyFile(file, info.size, stamp)
      if (signal.aborted) {
        return
      }
      if (result) {
        seen.add(stamp)
        if (await deliver({ ...result, modifiedAt: info.mtimeMs })) {
          return
        }
      }
    }
    await sleep(POLL_MS, undefined, { ref: false, signal }).catch(() => {})
  }
}

/** Resolves with the first new key file's text, or why not; `signal` stops the watch. */
export function watchFolderForGoogleKey(
  folder: string,
  signal: AbortSignal,
  since?: number,
  seen?: Set<string>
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
        resolve(result)
      }
    }
    const onAbort = (): void =>
      settle({ ok: false, message: stoppedWatchingMessage(), stopped: true })
    signal.addEventListener('abort', onAbort, { once: true })
    const onFile = async (result: GoogleSetupKeyFileResult): Promise<boolean> => {
      settle(result.ok ? { ok: true, text: result.text, modifiedAt: result.modifiedAt } : result)
      return true
    }
    void observeFolderForGoogleKeyFiles(folder, signal, onFile, since, seen)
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
