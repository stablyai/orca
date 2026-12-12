// agy treats any failed keychain write as a lost keychain: it moves the shared login into the
// token file of the app-data folder it runs with and deletes the keychain item. Chats refresh the
// same token at the same moment and race on that write (#60728), and a chat's folder is a slot no
// other agy reads. Orca publishes that login to agy's own token file, where the fallback of an agy
// run outside Orca leaves it and every agy finds it.

import type { Dirent } from 'node:fs'
import { readdir, rm, stat, writeFile } from 'node:fs/promises'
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
// Beside a login agy's shared stores already account for: Orca copied it in or published it. A
// login without one is agy's own fallback write.
const SHARED_MARKER = `${TOKEN_FILE}.orca-shared`

type KeychainItem = 'present' | 'absent' | 'locked'
/** `unpublished`: a stranded login is still to publish or mark, so look again. */
type Outcome = 'published' | 'none' | 'unpublished'

// Elsewhere agy's keyring writes don't race, and on a file-store host a slot's login is Orca's copy.
const strandsLoginsHere = (): boolean =>
  process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)

const mtimeMs = (path: string): Promise<number | null> =>
  stat(path).then(
    (file) => file.mtimeMs,
    () => null
  )

const createMarker = (folder: string): Promise<void> =>
  writeFile(join(folder, SHARED_MARKER), '', { flag: 'wx', mode: 0o600 })

export async function markAgyLoginShared(folder: string): Promise<void> {
  await createMarker(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
  })
}

export async function unmarkAgyLoginShared(folder: string): Promise<void> {
  await rm(join(folder, SHARED_MARKER), { force: true, maxRetries: 3 })
}

/** The folders of `folders` that `mark` succeeded in, in order. */
async function markedFolders(
  folders: readonly string[],
  mark: (folder: string) => Promise<void>
): Promise<string[]> {
  const marked = await Promise.all(
    folders.map((folder) =>
      mark(folder).then(
        () => folder,
        () => null
      )
    )
  )
  return marked.filter((folder) => folder !== null)
}

async function strandedLogin(
  folder: string
): Promise<{ folder: string; writtenAt: number } | null> {
  const writtenAt = await mtimeMs(join(folder, TOKEN_FILE))
  return writtenAt !== null && (await mtimeMs(join(folder, SHARED_MARKER))) === null
    ? { folder, writtenAt }
    : null
}

/** The first of `folders` whose login reads whole: agy may be mid-rewrite of a newer one. */
async function newestWholeLogin(folders: readonly string[]): Promise<string | null> {
  for (const folder of folders) {
    try {
      const contents = await readAntigravityCredentialFile(join(folder, TOKEN_FILE))
      if (contents !== null) {
        parseAntigravityNativeCredential(contents)
        return contents
      }
    } catch {
      // The next newest.
    }
  }
  return null
}

/** Publishes the newest login agy stranded in `folders` to its own token file when its keychain
 *  item and that file are both gone; with either there, only marks them shared. Call before
 *  removing a slot's login. Never throws. */
export function publishStrandedAgyLogin(
  folders: readonly string[],
  userHome: string,
  keychainItem: () => Promise<KeychainItem> = () => readAntigravityMacOSCredentialPresence()
): Promise<Outcome> {
  if (!strandsLoginsHere()) {
    return Promise.resolve('none')
  }
  const target = join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)
  // One at a time, so a second check finds the first one's publish instead of racing it.
  return inCredentialFileOrder(`${target}.stranded`, async (): Promise<Outcome> => {
    const stranded = (await Promise.all(folders.map(strandedLogin)))
      .filter((login) => login !== null)
      .sort((a, b) => b.writtenAt - a.writtenAt)
      .map(({ folder }) => folder)
    if (stranded.length === 0) {
      return 'none'
    }
    const item = (await mtimeMs(target)) === null ? await keychainItem() : 'present'
    if (item === 'locked') {
      return 'unpublished'
    }
    if (item === 'present') {
      const marked = await markedFolders(stranded, markAgyLoginShared)
      return marked.length === stranded.length ? 'none' : 'unpublished'
    }
    // Marked before the publish, and published only from a slot this call marked, so a later
    // sign-out is never undone from a login a running chat still keeps here. Orca stopping between
    // the two leaves that login unpublished, as it was before Orca recovered any.
    const mine = await markedFolders(stranded, createMarker)
    const contents = await newestWholeLogin(mine)
    const published =
      contents !== null &&
      (await createAntigravityFileCredentialBackend(target)
        .write(contents, null)
        .then(
          () => true,
          (error: unknown) => {
            console.warn("[antigravity] agy's stranded login not published:", error)
            return false
          }
        ))
    // Left for the next check, unless agy's token file was written meanwhile.
    if (!published && (await mtimeMs(target)) === null) {
      await Promise.all(mine.map(unmarkAgyLoginShared))
    }
    return published ? 'published' : 'unpublished'
  }).catch((error: unknown): Outcome => {
    console.warn("[antigravity] agy's stranded login not published:", error)
    return 'unpublished'
  })
}

export const antigravitySessionSlotsRoot = (dataDirectory: string): string =>
  join(dataDirectory, 'agy-sessions')

// A scan reads every chat slot, so checks at the same moment share one, and one that found nothing
// to do isn't repeated: for the same keychain item at all, or for a while with no item.
const QUIET_MS = 10_000
let lastScan: { key: string; at: number; outcome: Promise<Outcome> } | undefined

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
  const current =
    lastScan?.key === key && (itemCreatedAt || performance.now() - lastScan.at < QUIET_MS)
      ? lastScan
      : undefined
  if (current) {
    return (await current.outcome) === 'published'
  }
  const slotsRoot = antigravitySessionSlotsRoot(dataDirectory)
  const scan = {
    key,
    at: performance.now(),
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
  if (outcome !== 'none' && lastScan === scan) {
    lastScan = undefined
  }
  return outcome === 'published'
}
