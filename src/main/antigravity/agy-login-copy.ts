import { agyCredentialPresence } from './agy-credential-presence'
import { withBriefKeychainAccess } from './native-macos-credentials'
import { readAntigravityHostKeyring } from './native-credential-backend'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
// Where agy keeps its login in a file (SSH, WSL, containers, Linux without a session bus), it reads
// it from the app data folder it runs with: `<home>/antigravity-acp/antigravity-oauth-token[-unified]`
// on an Orca home, never agy's own `~/.gemini/antigravity-cli/…`. A copy of the slot agy reads, with
// its unified session flag, refreshed at each chat start, lets the login agy signs in with serve
// Orca's homes too. Not a link: agy rewrites the file in place on refresh, and through a link a
// running chat would write its login back into `~/.gemini`, undoing a logout or an account switch.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { stat, chmod, lstat, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'
import { basename, dirname, join } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import {
  antigravityUsesFileStoreAsync,
  reconcileAbandonedAntigravityCredentialSwitch
} from './native-file-credentials'
import {
  ANTIGRAVITY_LOGIN_FILES,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot,
  isAgyLoginArtifactFileName,
  isAgyLoginTempFileName,
  writeUnifiedSessionFlag,
  type AntigravityCredentialSlot
} from './native-credential-slot'
import { readAntigravityKeyringFallback, resolveAgyCopySlot } from './native-linux-file-fallback'
import {
  markAgyLoginAbsent,
  publishStrandedAgyLogin,
  unmarkAgyLoginAbsent
} from './agy-stranded-login'

export async function readAgyHostLogin(home: string, slot: AntigravityCredentialSlot) {
  if ((await readAntigravityKeyringFallback(home)) === 'active') {
    return
  }
  const login = await withBriefKeychainAccess(() => readAntigravityHostKeyring(slot))
  if (login && Boolean(login.unified) !== (slot === 'unified')) {
    throw new Error('Antigravity is switching accounts; try again in a moment.')
  }
  return login?.contents
}

/** agy's login when it is whole: a file mid-rewrite (agy truncates, then writes) reads as empty or
 *  cut short, and must not replace a good copy. */
function wholeLogin(login: Buffer | null): Buffer | null | 'unreadable' {
  if (login === null) {
    return null
  }
  try {
    const parse = agyProfileRoutingEnabled() ? parseAntigravityNativeCredential : JSON.parse
    parse(login.toString('utf8'))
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
      .filter(isAgyLoginTempFileName)
      .map((name) => rm(join(folder, name), { force: true, maxRetries: 3 }))
  )
}

/** Removes every agy login file, its unified session flag and staging temps from an app-data
 *  folder, once a login agy stranded there is published to `userHome`. */
export async function removeAgyLoginFromAppDataDir(
  folder: string,
  userHome: string
): Promise<void> {
  if (!agyProfileRoutingEnabled()) {
    await publishStrandedAgyLogin([folder], userHome)
  }
  const names = new Set([...ANTIGRAVITY_LOGIN_FILES, ...(await readdir(folder).catch(() => []))])
  await Promise.all(
    [...names]
      .filter(isAgyLoginArtifactFileName)
      .map((name) => rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 }))
  )
}

/** Leaves `folder` reading `slot` as agy's own home does: its flag set only for the unified slot,
 *  and no other slot's login left behind; no login at all when `slot` is null. Token first, so the
 *  flag never selects a missing login. */
async function settleCopiedSlot(
  folder: string,
  slot: AntigravityCredentialSlot | null,
  writeFlag: boolean
): Promise<void> {
  const flag = join(folder, ANTIGRAVITY_UNIFIED_SESSION_FILE)
  if (!writeFlag) {
    await rm(flag, { recursive: true, force: true, maxRetries: 3 })
  } else {
    const flagEntry = await lstat(flag).catch(() => null)
    if (flagEntry?.isDirectory()) {
      await rm(flag, { recursive: true, force: true, maxRetries: 3 })
    }
    if (!flagEntry?.isFile()) {
      await writeUnifiedSessionFlag(flag)
    }
  }
  const stale = (['legacy', 'unified'] as const).filter((other) => other !== slot)
  await Promise.all(
    stale.map((other) =>
      rm(join(folder, antigravityTokenFileForSlot(other)), {
        recursive: true,
        force: true,
        maxRetries: 3
      })
    )
  )
}

/** Keeps an Orca home holding a private copy of agy's own login files for a Google method, and none
 *  for a key or gcloud, which mustn't find one, nor once agy has no login (signed out). Orca's
 *  server never wrote these files, so whatever is there is Orca's copy. False when the home may not
 *  hold agy's current login; 'pending' when a switch or a stale copy must block the launch. */
export function copyAgyLoginIntoOrcaHome(
  chatHome: string,
  userHome: string,
  google: boolean,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean | 'pending'> {
  return copyAgyLoginIntoAppDataDir(join(chatHome, ANTIGRAVITY_ACP_HOME), userHome, google, env)
}

/** Keeps an app-data folder holding a private copy of the login file agy's own home reads for a
 *  Google method. */
export async function copyAgyLoginIntoAppDataDir(
  folder: string,
  userHome: string,
  google: boolean,
  env: NodeJS.ProcessEnv = process.env,
  deferKeyring = false
): Promise<boolean | 'pending'> {
  let recoveredFromSwitch = false
  let staleCopyNeedsReplacement = false
  try {
    await sweepTemps(folder)
    // Before the copy below replaces or removes it.
    if (!agyProfileRoutingEnabled()) {
      await publishStrandedAgyLogin([folder], userHome, undefined, env)
    }
    const keyringBypassed = google ? await antigravityUsesFileStoreAsync(env) : false
    const resolved = google
      ? await resolveAgyCopySlot({ userHome, keyringBypassed, env })
      : { slot: null, needsFlag: false }
    if (resolved.slot === 'unreadable') {
      if (agyProfileRoutingEnabled()) {
        await settleCopiedSlot(folder, null, false)
      }
      return 'pending'
    }
    const slot = resolved.slot
    const name = antigravityTokenFileForSlot(slot ?? 'legacy')
    const file = join(folder, name)
    const target = join(userHome, '.gemini', 'antigravity-cli', name)
    const entry = await lstat(file).catch(() => null)
    const needsFlag = resolved.needsFlag || (slot === 'unified' && agyProfileRoutingEnabled())
    // A flag or another slot's login left from before may select a stale login.
    const own = needsFlag ? [name, ANTIGRAVITY_UNIFIED_SESSION_FILE] : [name]
    staleCopyNeedsReplacement = (await readdir(folder).catch(() => []))
      .filter(isAgyLoginArtifactFileName)
      .some((other) => !own.includes(other))
    const readTarget = () =>
      readFile(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return null
        }
        throw error
      })
    // Only a missing file means agy has no login; any other read error keeps the copy as it is.
    let source = slot ? await readTarget() : null
    if (agyProfileRoutingEnabled() && slot && source === null && !keyringBypassed) {
      // The shared chat home outlives a session. Only the disposable destination needs the secret.
      if (deferKeyring) {
        await settleCopiedSlot(folder, null, false)
        return (await agyCredentialPresence(userHome, {
          env,
          trustKeyringFallbackMarker: false,
          requireConfirmedCredentials: true
        })) === 'present'
          ? true
          : 'pending'
      }
      const contents = await readAgyHostLogin(userHome, slot)
      source = contents ? Buffer.from(contents) : null
    }
    if (!agyProfileRoutingEnabled() && slot && source === null && process.platform !== 'win32') {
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
    if (agyProfileRoutingEnabled() && google && (!login || login === 'unreadable')) {
      await settleCopiedSlot(folder, null, false)
      return 'pending'
    }
    if (login === 'unreadable') {
      return staleCopyNeedsReplacement ? 'pending' : false
    }
    if (!login) {
      staleCopyNeedsReplacement ||= Boolean(entry)
      await settleCopiedSlot(folder, null, false)
      // Unmarked, a login agy strands here later is left as it was before Orca recovered any; agy
      // on its unified login reads no legacy one, so none it strands then is to be recovered.
      await (
        agyProfileRoutingEnabled() || slot === 'unified' || keyringBypassed
          ? unmarkAgyLoginAbsent(folder)
          : markAgyLoginAbsent(folder, env)
      ).catch((error: unknown) => {
        console.warn('[antigravity] chat home not marked as holding no login:', error)
      })
      return true
    }
    // First, so the copy is never taken for a login agy stranded here.
    await unmarkAgyLoginAbsent(folder)
    if (
      entry?.isFile() &&
      (!agyProfileRoutingEnabled() || entry.nlink === 1) &&
      (await readFile(file)).equals(login)
    ) {
      await chmod(file, 0o600)
    } else {
      staleCopyNeedsReplacement ||= Boolean(entry)
      // Written aside and renamed in, so an agy reading it never sees half a file; a link is replaced.
      const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
      await writeFile(temp, login, { mode: 0o600 })
      await rename(temp, file).catch(async (error: unknown) => {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      })
    }
    await settleCopiedSlot(folder, slot, needsFlag)
    return true
  } catch (error) {
    console.warn("[antigravity] agy's login not copied into the chat home:", error)
    if (agyProfileRoutingEnabled()) {
      await settleCopiedSlot(folder, null, false)
      return 'pending'
    }
    return recoveredFromSwitch || staleCopyNeedsReplacement ? 'pending' : false
  }
}

export async function withPrivateDestination<T>(
  path: string,
  run: (dir: string, check: () => Promise<void>) => Promise<T>,
  cleanup?: (dir: string) => Promise<void>
) {
  const options = { create: true, rejectLinks: true }
  const pin = await openPinnedSubdirectory(dirname(path), [basename(path)], options)
  assert(pin)
  try {
    const entry = await stat(pin.dirPath)
    const check = async () => {
      await pin.assertStillContained()
      const current = await lstat(path)
      assert(current.isDirectory() && current.dev === entry.dev && current.ino === entry.ino)
      assert(!process.getuid || entry.uid === process.getuid())
    }
    await check()
    try {
      const result = await run(pin.dirPath, check)
      await check()
      return result
    } catch (error) {
      if (cleanup && process.platform !== 'linux') {
        await check()
      }
      await cleanup?.(pin.dirPath)
      throw error
    }
  } finally {
    await pin.close()
  }
}
