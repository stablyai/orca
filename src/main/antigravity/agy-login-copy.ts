// Where agy keeps its login in a file (SSH, WSL, containers, Linux without a session bus), it reads
// it from the app data folder it runs with: `<home>/antigravity-acp/antigravity-oauth-token` on an
// Orca home, never agy's own `~/.gemini/antigravity-cli/…`. A copy, refreshed at each chat start,
// lets the login agy signs in with serve Orca's homes too. Not a link: agy rewrites the file in
// place on refresh, and through a link a running chat would write its login back into `~/.gemini`,
// undoing a logout or an account switch.

import { randomUUID } from 'node:crypto'
import { chmod, lstat, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import { reconcileAbandonedAntigravityCredentialSwitch } from './native-file-credentials'
import {
  markAgyLoginAbsent,
  publishStrandedAgyLogin,
  unmarkAgyLoginAbsent
} from './agy-stranded-login'
import { AGY_UNIFIED_SESSION_FLAG, syncAgyUnifiedSessionFlag } from './agy-unified-session'
import {
  AGY_UNIFIED_LOGIN_FILE,
  agyKeepsUnifiedLoginInFile,
  agyOwnLoginMarkerRule,
  syncAgyUnifiedLogin
} from './agy-unified-login'

const TOKEN_FILE = 'antigravity-oauth-token'
// Staging temps of the legacy login and of the unified login files.
const TEMP = new RegExp(`^${TOKEN_FILE}(?:-unified(?:-session)?)?\\..+\\.tmp$`)

/** agy's login when it is whole: a file mid-rewrite (agy truncates, then writes) reads as empty or
 *  cut short, and must not replace a good copy. */
function wholeLogin(login: Buffer | null): Buffer | null | 'unreadable' {
  if (login === null) {
    return null
  }
  try {
    JSON.parse(login.toString('utf8'))
    return login
  } catch {
    return 'unreadable'
  }
}

/** Temp files a crash left between write and rename hold the login too. */
async function sweepTemps(folder: string): Promise<void> {
  const names = await readdir(folder).catch(() => [])
  await Promise.all(
    names
      .filter((name) => TEMP.test(name))
      .map((name) => rm(join(folder, name), { force: true, maxRetries: 3 }))
  )
}

/** Removes any agy login files and their staging temps from an app-data folder, once a login agy
 *  stranded there is published to `userHome`. */
export async function removeAgyLoginFromAppDataDir(
  folder: string,
  userHome: string
): Promise<void> {
  await publishStrandedAgyLogin([folder], userHome)
  await Promise.all([
    rm(join(folder, TOKEN_FILE), { force: true, maxRetries: 3 }),
    rm(join(folder, AGY_UNIFIED_LOGIN_FILE), { force: true, maxRetries: 3 }),
    rm(join(folder, AGY_UNIFIED_SESSION_FLAG), { recursive: true, force: true, maxRetries: 3 }),
    sweepTemps(folder)
  ])
}

/** Keeps an Orca home holding a private copy of agy's own login file for a Google method, and none
 *  for a key or gcloud, which mustn't find one, nor once agy has no login (signed out). Orca's
 *  server never wrote this file, so whatever is there is Orca's copy. Keyring hosts have no login
 *  file and share the OS login. Never fails the launch; false when the home may not hold agy's
 *  current login. */
export function copyAgyLoginIntoOrcaHome(
  chatHome: string,
  userHome: string,
  google: boolean,
  env: NodeJS.ProcessEnv = process.env,
  options?: AgyLoginCopyOptions
): Promise<boolean | 'pending'> {
  return copyAgyLoginIntoAppDataDir(
    join(chatHome, ANTIGRAVITY_ACP_HOME),
    userHome,
    google,
    env,
    options
  )
}

export type AgyLoginCopyOptions = {
  /** Whether this launch restored a selected saved account as agy's legacy login, whose login then
   *  wins over a unified session's flag; unset reads the host's selection. */
  savedAccount?: boolean
}

/** The copy options a launch's own saved-account restore implies: none when it ran none; a foreign
 *  launch, or one with no saved account selected (an empty `target`), restored none. */
export function agyLoginCopyOptionsFor(
  login: { key: string; target: string } | { foreign: true } | undefined
): AgyLoginCopyOptions {
  return login === undefined ? {} : { savedAccount: !('foreign' in login) && login.target !== '' }
}

/** Keeps an app-data folder holding a private copy of agy's own login files for a Google method:
 *  the legacy token and, where agy keeps one, its unified token, plus the unified session flag:
 *  beside the unified token on a file-store host, or where that login is in the macOS keychain. */
export async function copyAgyLoginIntoAppDataDir(
  folder: string,
  userHome: string,
  google: boolean,
  env: NodeJS.ProcessEnv = process.env,
  options?: AgyLoginCopyOptions
): Promise<boolean | 'pending'> {
  const legacy = await copyLegacyAgyLogin(folder, userHome, google)
  // Where agy keeps its unified login in the OS store, a unified file is stale: no copy of it stays,
  // and the flag is left to the sync below (on a macOS keychain host it stands for that login).
  const fileStore = await agyKeepsUnifiedLoginInFile(userHome, env)
  const marker = fileStore ? await agyOwnLoginMarkerRule(userHome, options?.savedAccount) : 'skip'
  const unified =
    legacy === 'pending' ||
    (await syncAgyUnifiedLogin(
      folder,
      join(userHome, '.gemini', 'antigravity-cli'),
      google && fileStore,
      marker
    ))
  await syncAgyUnifiedSessionFlag(folder, userHome, google, env)
  return legacy === 'pending' ? legacy : legacy && unified
}

async function copyLegacyAgyLogin(
  folder: string,
  userHome: string,
  google: boolean
): Promise<boolean | 'pending'> {
  const file = join(folder, TOKEN_FILE)
  const target = join(userHome, '.gemini', 'antigravity-cli', TOKEN_FILE)
  let recoveredFromSwitch = false
  let staleCopyNeedsReplacement = false
  try {
    await sweepTemps(folder)
    // Before the copy below replaces or removes it.
    await publishStrandedAgyLogin([folder], userHome)
    const entry = await lstat(file).catch(() => null)
    const readTarget = () =>
      readFile(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return null
        }
        throw error
      })
    // Only a missing file means agy has no login; any other read error keeps the copy as it is.
    let source = google ? await readTarget() : null
    if (google && source === null && process.platform !== 'win32') {
      const settlement = await waitForAntigravityCredentialSwitchSettlement(target)
      if (settlement === 'conflict') {
        return 'pending'
      }
      if (settlement === 'pending') {
        const recovery = await reconcileAbandonedAntigravityCredentialSwitch(target)
        if (recovery.status !== 'reconciled') {
          return 'pending'
        }
        recoveredFromSwitch = recovery.contents !== null
        source = await readTarget()
      } else if (settlement === 'settled') {
        source = await readTarget()
      } else {
        return false
      }
      if (source === null && (await hasCrossProcessAntigravityCredentialSwitch(target))) {
        return 'pending'
      }
    }
    const login = wholeLogin(source)
    if (login === 'unreadable') {
      return false
    }
    if (!login) {
      if (entry) {
        staleCopyNeedsReplacement = true
        await rm(file, { force: true })
      }
      // Unmarked, a login agy strands here later is left as it was before Orca recovered any.
      await markAgyLoginAbsent(folder).catch((error: unknown) => {
        console.warn('[antigravity] chat home not marked as holding no login:', error)
      })
      return true
    }
    // First, so the copy is never taken for a login agy stranded here.
    await unmarkAgyLoginAbsent(folder)
    if (entry?.isFile() && (await readFile(file)).equals(login)) {
      await chmod(file, 0o600)
      return true
    }
    if (entry) {
      staleCopyNeedsReplacement = true
    }
    // Written aside and renamed in, so an agy reading it never sees half a file; a link is replaced.
    const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
    await writeFile(temp, login, { mode: 0o600 })
    await rename(temp, file).catch(async (error: unknown) => {
      await rm(temp, { force: true })
      throw error
    })
    return true
  } catch (error) {
    console.warn("[antigravity] agy's login not copied into the chat home:", error)
    return recoveredFromSwitch || staleCopyNeedsReplacement ? 'pending' : false
  }
}
