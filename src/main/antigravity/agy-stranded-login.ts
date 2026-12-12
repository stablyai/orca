// agy treats any failed keychain write as a lost keychain: it moves the shared login into the
// token file of the app-data folder it runs with and deletes the keychain item. Chats refresh the
// same token at the same moment and race on that write (#60728), and a chat's folder is a slot no
// other agy reads. Orca publishes that login to agy's own token file, where the fallback of an agy
// run outside Orca leaves it and every agy finds it.

import type { Dirent } from 'node:fs'
import { readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { isNativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import {
  createAntigravityFileCredentialBackend,
  forcesAntigravityFileStore,
  readAntigravityCredentialFile
} from './native-file-credentials'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { readAntigravityMacOSCredentialPresence } from './native-macos-credentials'

const TOKEN_FILE = 'antigravity-oauth-token'
/** Left where Orca starts agy with no login file. A login beside one is agy's own fallback write;
 *  one without is a copy Orca made, whenever it made it. */
export const AGY_NO_LOGIN_MARKER = `${TOKEN_FILE}.orca-empty`
const STAT_BATCH = 64

type KeychainItem = 'present' | 'absent' | 'locked'
/** `unpublished`: a stranded login is still to publish, so look again. */
type Outcome = 'published' | 'none' | 'unpublished'

// Elsewhere agy's keyring writes don't race, and on a file-store host a slot's login is Orca's copy.
const strandsLoginsHere = (): boolean =>
  process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)

const mtimeMs = (path: string): Promise<number | null> =>
  stat(path).then(
    (file) => file.mtimeMs,
    () => null
  )

const marker = (folder: string): string => join(folder, AGY_NO_LOGIN_MARKER)

/** Records that Orca left no login in `folder`, so one found there later is agy's own. */
export async function markAgyLoginAbsent(folder: string): Promise<void> {
  if (!strandsLoginsHere()) {
    return
  }
  await writeFile(marker(folder), '', { flag: 'wx', mode: 0o600 }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
  )
}

/** For a login Orca is about to copy into `folder`. */
export async function unmarkAgyLoginAbsent(folder: string): Promise<void> {
  if (process.platform === 'darwin') {
    await rm(marker(folder), { force: true, maxRetries: 3 })
  }
}

/** The folders of `folders` holding a login agy stranded, newest first. */
async function strandedLogins(folders: readonly string[]): Promise<string[]> {
  const found: { folder: string; writtenAt: number }[] = []
  // In batches, so a scan of every slot leaves room for other file work.
  for (let start = 0; start < folders.length; start += STAT_BATCH) {
    const batch = await Promise.all(
      folders.slice(start, start + STAT_BATCH).map(async (folder) => {
        const writtenAt = await mtimeMs(join(folder, TOKEN_FILE))
        return writtenAt !== null && (await mtimeMs(marker(folder))) !== null
          ? { folder, writtenAt }
          : null
      })
    )
    found.push(...batch.filter((login) => login !== null))
  }
  return found.sort((a, b) => b.writtenAt - a.writtenAt).map(({ folder }) => folder)
}

/** The first of `folders` whose login reads whole: agy may be mid-rewrite of a newer one. */
async function newestWholeLogin(
  folders: readonly string[]
): Promise<{ folder: string; contents: string } | null> {
  for (const folder of folders) {
    try {
      const contents = await readAntigravityCredentialFile(join(folder, TOKEN_FILE))
      if (contents !== null) {
        parseAntigravityNativeCredential(contents)
        return { folder, contents }
      }
    } catch {
      // The next newest.
    }
  }
  return null
}

/** The folders of `folders` whose marker this call removed: one caller at most gets each. */
async function claimed(folders: readonly string[]): Promise<string[]> {
  const mine = await Promise.all(
    folders.map((folder) =>
      unlink(marker(folder)).then(
        () => folder,
        () => null
      )
    )
  )
  return mine.filter((folder) => folder !== null)
}

/** Publishes the newest login agy stranded in `folders` to its own token file when its keychain
 *  item and that file are both gone; with either there, the logins stop counting as stranded.
 *  Call before removing a slot's login. Never throws. */
export async function publishStrandedAgyLogin(
  folders: readonly string[],
  userHome: string,
  keychainItem: () => Promise<KeychainItem> = () => readAntigravityMacOSCredentialPresence()
): Promise<Outcome> {
  // Unqueued when nothing is stranded, as at nearly every chat start.
  if (!strandsLoginsHere() || (await strandedLogins(folders)).length === 0) {
    return 'none'
  }
  const target = join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)
  // One at a time, so a second check finds the first one's publish instead of racing it.
  return inCredentialFileOrder(`${target}.stranded`, async (): Promise<Outcome> => {
    const stranded = await strandedLogins(folders)
    if (stranded.length === 0) {
      return 'none'
    }
    const item = (await mtimeMs(target)) === null ? await keychainItem() : 'present'
    if (item === 'locked') {
      return 'unpublished'
    }
    const login = item === 'absent' ? await newestWholeLogin(stranded) : null
    if (item === 'absent' && !login) {
      return 'unpublished'
    }
    // Claimed before the publish, and published only from a slot this call claimed, so a later
    // sign-out is never undone from a login a running chat still keeps here. Orca stopping between
    // the two leaves that login unpublished, as it was before Orca recovered any.
    const mine = await claimed(stranded)
    if (!login) {
      return 'none'
    }
    const published =
      mine.includes(login.folder) &&
      (await createAntigravityFileCredentialBackend(target)
        .write(login.contents, null)
        .then(
          () => true,
          (error: unknown) => {
            console.warn("[antigravity] agy's stranded login not published:", error)
            return false
          }
        ))
    // Left for the next check, unless agy's token file was written meanwhile.
    if (!published && (await mtimeMs(target)) === null) {
      await Promise.all(mine.map((folder) => markAgyLoginAbsent(folder).catch(() => undefined)))
    }
    return published ? 'published' : 'unpublished'
  }).catch((error: unknown): Outcome => {
    console.warn("[antigravity] agy's stranded login not published:", error)
    return 'unpublished'
  })
}

export const antigravitySessionSlotsRoot = (dataDirectory: string): string =>
  join(dataDirectory, 'agy-sessions')

// A scan reads every chat slot, so checks at the same moment share one, and it isn't repeated for
// a while: at all for the same keychain item once nothing in the slots concerned it.
const QUIET_MS = 10_000
let lastScan: { key: string; at: number; settled: boolean; outcome: Promise<Outcome> } | undefined

/** `publishStrandedAgyLogin` over every chat slot under Orca's `dataDirectory`, for a caller that
 *  just read whether agy has its keychain item, created at `itemCreatedAt`. True when a login was
 *  published. */
export async function publishStrandedAgyLoginFromSlots(
  dataDirectory: string,
  userHome: string,
  keychainItem: 'absent' | 'present',
  itemCreatedAt?: string
): Promise<boolean> {
  if (!strandsLoginsHere()) {
    return false
  }
  const key = [dataDirectory, userHome, keychainItem, itemCreatedAt].join('\0')
  if (lastScan?.key === key && (lastScan.settled || performance.now() - lastScan.at < QUIET_MS)) {
    return (await lastScan.outcome) === 'published'
  }
  const slotsRoot = antigravitySessionSlotsRoot(dataDirectory)
  const scan = {
    key,
    at: performance.now(),
    settled: false,
    outcome: readdir(slotsRoot, { withFileTypes: true })
      .catch((): Dirent[] => [])
      .then((entries) =>
        publishStrandedAgyLogin(
          entries
            // Dirents read the entry itself, so a linked folder is never followed.
            .filter((entry) => entry.isDirectory() && isNativeChatScratchFolderName(entry.name))
            .map((entry) => join(slotsRoot, entry.name)),
          userHome,
          async () => keychainItem
        )
      )
  }
  lastScan = scan
  const outcome = await scan.outcome
  if (outcome === 'published') {
    if (lastScan === scan) {
      lastScan = undefined
    }
  } else {
    scan.settled = outcome === 'none' && Boolean(itemCreatedAt)
  }
  return outcome === 'published'
}
