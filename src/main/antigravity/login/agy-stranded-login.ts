// agy treats any failed keychain write as a lost keychain: it moves the shared login into the
// token file of the app-data folder it runs with and deletes the keychain item. Chats refresh the
// same token at the same moment and race on that write (#60728), and a chat's folder is a slot no
// other agy reads. Orca publishes that login to agy's own token file, where the fallback of an agy
// run outside Orca leaves it and every agy finds it.

import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { antigravityLoginGrant } from '../accounts/native-account-usage-schema'
import { inCredentialFileOrder } from '../../credentials/credential-file-io'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName
} from '../../native-chat/conversation-files/native-chat-scratch-folder'
import {
  antigravityUsesFileStoreAsync,
  createAntigravityFileCredentialBackend,
  readAntigravityCredentialFile
} from '../credentials/native-file-credentials'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredentialPresence
} from '../credentials/native-macos-credentials'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  resolveActiveAntigravitySlot
} from '../credentials/native-credential-slot'

const TOKEN_FILE = 'antigravity-oauth-token'
/** Left where Orca starts agy on its legacy login with no login file. A login beside one is agy's
 *  own fallback write, to recover; one without is never recovered, whoever wrote it. */
export const AGY_NO_LOGIN_MARKER = `${TOKEN_FILE}.orca-empty`
const STAT_BATCH = 64

type KeychainItem = 'present' | 'absent' | 'locked'
/** `unpublished`: a stranded login is still to publish, so look again. */
type Outcome = 'published' | 'none' | 'unpublished'

// Elsewhere agy's keyring writes don't race, and on a file-store host a slot's login is Orca's copy.
const strandsLoginsHere = async (env: NodeJS.ProcessEnv): Promise<boolean> =>
  process.platform === 'darwin' && !(await antigravityUsesFileStoreAsync(env))

const mtimeMs = (path: string): Promise<number | null> =>
  stat(path).then(
    (file) => file.mtimeMs,
    () => null
  )

const marker = (folder: string): string => join(folder, AGY_NO_LOGIN_MARKER)

/** Records that Orca left no login in `folder`, so one found there later is agy's own. */
export async function markAgyLoginAbsent(
  folder: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (!(await strandsLoginsHere(env))) {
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

/** For a `folder` whose later login isn't to be recovered: a copy Orca is about to make, or what
 *  agy on its unified login strands there. */
export async function unmarkAgyLoginAbsent(folder: string): Promise<void> {
  if (process.platform === 'darwin') {
    await rm(marker(folder), { force: true, maxRetries: 3 })
  }
}

/** `probe` over `folders` a batch at a time, so a pass over every slot leaves room for other
 *  file work; the results that aren't null, in order. */
async function inBatches<T>(
  folders: readonly string[],
  probe: (folder: string) => Promise<T | null>
): Promise<T[]> {
  const found: T[] = []
  for (let start = 0; start < folders.length; start += STAT_BATCH) {
    const batch = await Promise.all(folders.slice(start, start + STAT_BATCH).map(probe))
    found.push(...batch.filter((result) => result !== null))
  }
  return found
}

/** The folders of `folders` holding a login agy stranded, newest first. */
async function strandedLogins(folders: readonly string[]): Promise<string[]> {
  const found = await inBatches(folders, async (folder) => {
    const writtenAt = await mtimeMs(join(folder, TOKEN_FILE))
    // Not where agy ran on its unified login: what a fallback of that one writes isn't known.
    return writtenAt !== null &&
      (await mtimeMs(marker(folder))) !== null &&
      (await mtimeMs(join(folder, ANTIGRAVITY_UNIFIED_SESSION_FILE))) === null
      ? { folder, writtenAt }
      : null
  })
  return found.sort((a, b) => b.writtenAt - a.writtenAt).map(({ folder }) => folder)
}

/** The first of `folders` whose login reads whole: agy may be mid-rewrite of a newer one. */
async function newestWholeLogin(
  folders: readonly string[]
): Promise<{ folder: string; credential: AntigravityNativeCredential } | null> {
  for (const folder of folders) {
    try {
      const contents = await readAntigravityCredentialFile(join(folder, TOKEN_FILE))
      if (contents !== null) {
        return { folder, credential: parseAntigravityNativeCredential(contents) }
      }
    } catch {
      // The next newest.
    }
  }
  return null
}

/** The folders of `folders` whose marker this call removed: one caller at most gets each. */
function claimed(folders: readonly string[]): Promise<string[]> {
  return inBatches(folders, (folder) =>
    unlink(marker(folder)).then(
      () => folder,
      () => null
    )
  )
}

// Folders whose marker a publish holds claimed and may yet put back.
const claiming = new Set<string>()

/** Whether agy has a login in the keychain that every chat reads: the item of the slot its
 *  unified session flag selects. */
async function agyKeychainLogin(
  userHome: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<KeychainItem> {
  const slot = await resolveActiveAntigravitySlot({ userHome, keyringBypassed: false, env })
  if (slot === 'unreadable') {
    return 'locked'
  }
  const item = await readAntigravityMacOSCredentialPresence(macosCredentialTargetForSlot(slot))
  if (item === 'timeout' || item === 'locked') {
    return 'locked'
  }
  // agy on its unified login never reads a legacy one, so there is none to recover.
  return slot === 'unified' ? 'present' : item
}

const agyLoginFile = (userHome: string): string =>
  join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)

// One queue for a home's recoveries, whole-slot scans included, so each finds what the one before
// it did: a check that saw the keychain item always ends before a later look for a login to publish.
const inTurn = <T>(userHome: string, run: () => Promise<T>): Promise<T> =>
  inCredentialFileOrder(`${agyLoginFile(userHome)}.stranded`, run)

async function publishInTurn(
  folders: readonly string[],
  userHome: string,
  keychainItem: () => Promise<KeychainItem>,
  env: NodeJS.ProcessEnv = process.env
): Promise<Outcome> {
  const target = agyLoginFile(userHome)
  try {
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
    mine.forEach((folder) => claiming.add(folder))
    try {
      let replaced = false
      const published =
        mine.includes(login.folder) &&
        (await createAntigravityFileCredentialBackend(target)
          .write(login.credential.contents, null, async () => {
            // The slot scan may have started before another login reached the Keychain.
            const latest = await agyKeychainLogin(userHome, env)
            if (latest !== 'absent') {
              replaced = latest === 'present'
              throw new Error('Antigravity login changed.')
            }
          })
          .then(
            () => true,
            (error: unknown) => {
              if (!replaced) {
                console.warn("[antigravity] agy's stranded login not published:", error)
              }
              return false
            }
          ))
      if (replaced) {
        return 'none'
      }
      // Left for the next check, unless agy's token file was written meanwhile.
      if (!published && (await mtimeMs(target)) === null) {
        await Promise.all(
          mine.map((folder) => markAgyLoginAbsent(folder, env).catch(() => undefined))
        )
      }
      return published ? 'published' : 'unpublished'
    } finally {
      mine.forEach((folder) => claiming.delete(folder))
    }
  } catch (error) {
    console.warn("[antigravity] agy's stranded login not published:", error)
    return 'unpublished'
  }
}

/** Publishes the newest login agy stranded in `folders` to its own token file when its keychain
 *  item and that file are both gone; with either there, the logins stop counting as stranded.
 *  Call before removing a slot's login. Never throws. */
export async function publishStrandedAgyLogin(
  folders: readonly string[],
  userHome: string,
  keychainItem?: () => Promise<KeychainItem>,
  env: NodeJS.ProcessEnv = process.env
): Promise<Outcome> {
  if (!(await strandsLoginsHere(env))) {
    return 'none'
  }
  const checkKeychain = keychainItem ?? (() => agyKeychainLogin(userHome, env))
  // Unqueued when nothing is stranded, as at nearly every chat start. A folder mid-publish waits
  // its turn, so Orca never copies a login in just before the marker is put back.
  if (
    !folders.some((folder) => claiming.has(folder)) &&
    (await strandedLogins(folders)).length === 0
  ) {
    return 'none'
  }
  return inTurn(userHome, () => publishInTurn(folders, userHome, checkKeychain, env))
}

export const antigravitySessionSlotsRoot = (dataDirectory: string): string =>
  join(dataDirectory, 'agy-sessions')

/** Free the chat for its next launch. An unowned slot goes through the same recovery and cleanup. */
export function moveStrandedAgyLoginAside(folder: string, userHome: string): Promise<void> {
  return inTurn(userHome, async () => {
    // A recovery or account removal may have claimed the login since the failed attempt.
    if (!(await strandedLogins([folder])).length) {
      return
    }
    const root = antigravitySessionSlotsRoot(getProfileUserDataPath())
    const spare = join(root, nativeChatScratchFolderName(randomUUID()))
    await mkdir(root, { recursive: true, mode: 0o700 })
    await mkdir(spare, { mode: 0o700 })
    await writeFile(marker(spare), '', { flag: 'wx', mode: 0o600 })
    await rename(join(folder, TOKEN_FILE), join(spare, TOKEN_FILE))
  })
}

async function chatFolders(dataDirectory: string): Promise<string[]> {
  const slotsRoot = antigravitySessionSlotsRoot(dataDirectory)
  const entries = await readdir(slotsRoot, { withFileTypes: true }).catch((): Dirent[] => [])
  return (
    entries
      // Dirents read the entry itself, so a linked folder is never followed.
      .filter((entry) => entry.isDirectory() && isNativeChatScratchFolderName(entry.name))
      .map((entry) => join(slotsRoot, entry.name))
  )
}

/** A removed account's fallback must become an ordinary disposable copy before the next retry. */
export async function forgetStrandedAgyLogin(removed: AntigravityNativeCredential): Promise<void> {
  const grant = antigravityLoginGrant(removed)
  await inTurn(homedir(), async () => {
    const stranded = await strandedLogins(await chatFolders(getProfileUserDataPath()))
    await inBatches(stranded, async (folder) => {
      const login = await newestWholeLogin([folder])
      if (
        login &&
        (login.credential.contents === removed.contents ||
          (grant && antigravityLoginGrant(login.credential) === grant))
      ) {
        await unmarkAgyLoginAbsent(folder)
      }
      return null
    })
  })
}

/** `publishStrandedAgyLogin` over every chat slot under Orca's `dataDirectory`, for a caller that
 *  just read whether agy has its keychain item. True when a login was published. */
export async function publishStrandedAgyLoginFromSlots(
  dataDirectory: string,
  userHome: string,
  keychainItem: 'absent' | 'present',
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (!(await strandsLoginsHere(env))) {
    return false
  }
  const outcome = await inTurn(userHome, async () => {
    const folders = await chatFolders(dataDirectory)
    const found = await publishInTurn(folders, userHome, async () => keychainItem, env)
    // Signed out with nothing to recover: a login a chat still running keeps in memory and
    // strands here later is one the person signed out of.
    if (keychainItem === 'absent' && found === 'none') {
      await claimed(folders)
    }
    return found
  })
  return outcome === 'published'
}
