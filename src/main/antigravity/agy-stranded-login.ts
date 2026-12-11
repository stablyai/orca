// agy treats any failed keychain write as a lost keychain: it moves the shared login into the
// token file of the app-data folder it runs with and deletes the keychain item. Chats refresh the
// same token at the same moment and race on that write (#60728), and a chat's folder is a slot no
// other agy reads. Orca publishes that login to agy's own token file, where the fallback of an agy
// run outside Orca leaves it and every agy finds it.

import { readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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

const mtimeMs = (path: string): Promise<number | null> =>
  stat(path).then(
    (file) => file.mtimeMs,
    () => null
  )

export async function markAgyLoginShared(folder: string): Promise<void> {
  await writeFile(join(folder, SHARED_MARKER), '', { flag: 'wx', mode: 0o600 }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
  )
}

export async function unmarkAgyLoginShared(folder: string): Promise<void> {
  await rm(join(folder, SHARED_MARKER), { force: true, maxRetries: 3 })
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
  try {
    const stranded = (await Promise.all(folders.map(strandedLogin)))
      .filter((login) => login !== null)
      .sort((a, b) => b.writtenAt - a.writtenAt)
    if (stranded.length === 0) {
      return false
    }
    const target = join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)
    const item = (await mtimeMs(target)) === null ? await keychainItem() : 'present'
    if (item === 'locked') {
      return false
    }
    // Marked first, and published only from a marked slot: a later sign-out is never undone from
    // a login a running chat still keeps here.
    const marked = (
      await Promise.all(
        stranded.map(({ folder }) =>
          markAgyLoginShared(folder).then(
            () => folder,
            (error: unknown) => {
              console.warn("[antigravity] agy's login not marked as shared:", folder, error)
              return null
            }
          )
        )
      )
    ).filter((folder) => folder !== null)
    if (item === 'present') {
      return false
    }
    const contents = await newestWholeLogin(marked)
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
      await Promise.all(marked.map(unmarkAgyLoginShared))
    }
    return published
  } catch (error) {
    console.warn("[antigravity] agy's stranded login not published:", error)
    return false
  }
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
