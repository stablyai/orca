// agy treats any failed keychain write as a lost keychain: it moves the shared login into the
// token file of the app-data folder it runs with and deletes the keychain item. Chats refresh the
// same token at the same moment and race on that write (#60728), and a chat's folder is a slot no
// other agy reads. Orca publishes that login to agy's own token file, where the fallback of an agy
// run outside Orca leaves it and every agy finds it.

import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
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
// Written before a publish and renamed to the marker after it: a slot that can't take a marker is
// never published from, and a publish cut short leaves the login still to recover.
const PENDING_MARKER = `${TOKEN_FILE}.orca-sharing`

type KeychainItem = 'present' | 'absent' | 'locked'

const mtimeMs = (path: string): Promise<number | null> =>
  stat(path).then(
    (file) => file.mtimeMs,
    () => null
  )

const createEmpty = (path: string): Promise<void> =>
  writeFile(path, '', { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
  })

export function markAgyLoginShared(folder: string): Promise<void> {
  return createEmpty(join(folder, SHARED_MARKER))
}

export async function unmarkAgyLoginShared(folder: string): Promise<void> {
  await Promise.all(
    [SHARED_MARKER, PENDING_MARKER].map((marker) =>
      rm(join(folder, marker), { force: true, maxRetries: 3 })
    )
  )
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
        (error: unknown) => {
          console.warn("[antigravity] agy's login not marked as shared:", folder, error)
          return null
        }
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
 *  removing a slot's login. Never throws; true when a login was published. */
export async function publishStrandedAgyLogin(
  folders: readonly string[],
  userHome: string,
  keychainItem: () => Promise<KeychainItem> = () => readAntigravityMacOSCredentialPresence()
): Promise<boolean> {
  // Elsewhere agy's keyring writes don't race, and on a file-store host a slot's login is Orca's copy.
  if (process.platform !== 'darwin' || forcesAntigravityFileStore(process.env)) {
    return false
  }
  const target = join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)
  // One at a time, so a second check finds the first one's publish instead of racing it.
  return inCredentialFileOrder(`${target}.stranded`, async () => {
    const stranded = (await Promise.all(folders.map(strandedLogin)))
      .filter((login) => login !== null)
      .sort((a, b) => b.writtenAt - a.writtenAt)
      .map(({ folder }) => folder)
    if (stranded.length === 0) {
      return false
    }
    const item = (await mtimeMs(target)) === null ? await keychainItem() : 'present'
    if (item === 'locked') {
      return false
    }
    if (item === 'present') {
      await markedFolders(stranded, markAgyLoginShared)
      return false
    }
    const pending = await markedFolders(stranded, (folder) =>
      createEmpty(join(folder, PENDING_MARKER))
    )
    const contents = await newestWholeLogin(pending)
    if (contents === null) {
      return false
    }
    // Throws on a login written here since the check above.
    await createAntigravityFileCredentialBackend(target).write(contents, null)
    await markedFolders(pending, (folder) =>
      rename(join(folder, PENDING_MARKER), join(folder, SHARED_MARKER))
    )
    return true
  }).catch((error: unknown) => {
    console.warn("[antigravity] agy's stranded login not published:", error)
    return false
  })
}

export const antigravitySessionSlotsRoot = (dataDirectory: string): string =>
  join(dataDirectory, 'agy-sessions')

/** `publishStrandedAgyLogin` over every chat slot under Orca's `dataDirectory`, for a caller that
 *  just read whether agy has its keychain item. */
export async function publishStrandedAgyLoginFromSlots(
  dataDirectory: string,
  userHome: string,
  keychainItem: 'absent' | 'present'
): Promise<boolean> {
  const slotsRoot = antigravitySessionSlotsRoot(dataDirectory)
  const slots = await readdir(slotsRoot).catch(() => [])
  return publishStrandedAgyLogin(
    slots.map((slot) => join(slotsRoot, slot)),
    userHome,
    async () => keychainItem
  )
}
