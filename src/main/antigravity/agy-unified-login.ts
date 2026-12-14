// Newer agy builds on a file-backed host (SSH, WSL, containers, Linux without a session bus) keep
// their Google login as `antigravity-oauth-token-unified`, beside a 0-byte
// `antigravity-oauth-token-unified-session` marker, instead of (or as well as) the legacy
// `antigravity-oauth-token`. agy reads both from the app data folder it runs with and silently
// signs in only when both are there, so every isolated home needs a copy of each that exists.

import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgyLoginStoreSnapshot } from './agy-login-store-snapshot'
import {
  antigravityUsesFileStoreAsync,
  readAntigravityCredentialFile
} from './native-file-credentials'
import { readAntigravityKeyringFallback } from './native-credential-backend'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  antigravityUnifiedLoginEnabled
} from './native-credential-slot'

/** The token first, so an agy that finds the marker also finds the token beside it. */
export const AGY_UNIFIED_LOGIN_FILES: readonly string[] = [
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE
]

const readOrNull = (path: string): Promise<Buffer | null> =>
  readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })

/** Copies one file in, written aside and renamed so an agy reading it never sees half a file. */
async function writeCopy(file: string, contents: Buffer): Promise<void> {
  const entry = await lstat(file).catch(() => null)
  if (entry?.isFile() && (await readFile(file)).equals(contents)) {
    await chmod(file, 0o600)
    return
  }
  const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
  try {
    await writeFile(temp, contents, { mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** How a copy treats the session marker. On a file-store host a copy holds exactly what agy's own
 *  home holds (a saved-account restore there flips the marker with the token it writes), except
 *  that a marker without its token reads to agy as an active unified session it can't sign in
 *  with, so `withToken` copies it only beside the unified token. `alone`: copied
 *  whenever present, from an Orca home a macOS keychain host already staged (the marker stands for
 *  the keychain's unified login there). `skip`: never touched, where `syncAgyUnifiedSessionFlag`
 *  keeps it. */
export type AgyUnifiedMarkerRule = 'withToken' | 'alone' | 'skip'

/** Whether agy keeps its login in files in `userHome` for a launch with `env` and reads the unified
 *  slot at all (`AGY_UNIFIED_LOGIN=0` turns it off), so a unified token file there is its login
 *  (the same store choice credential presence makes). Elsewhere agy keeps its unified login in the
 *  OS store, and a unified file, as a Mac keeps after agy's hour on its files following a keyring
 *  timeout, is stale: it is never copied, watched or counted. */
export async function agyKeepsUnifiedLoginInFile(
  userHome: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  return (
    antigravityUnifiedLoginEnabled(env) &&
    ((await readAntigravityKeyringFallback(userHome)) === 'active' ||
      (await antigravityUsesFileStoreAsync(env)))
  )
}

/** The unified login files from `sourceDir` that belong in a copy, in `AGY_UNIFIED_LOGIN_FILES`
 *  order, `null` for each that doesn't; `rewriting` while agy has truncated the token to rewrite
 *  it, which must not replace a good copy. */
async function readAgyUnifiedLoginSources(
  sourceDir: string,
  marker: AgyUnifiedMarkerRule,
  withToken = true
): Promise<(Buffer | null)[] | 'rewriting'> {
  // Without the token (a host whose unified login is in the OS store), only the marker may count.
  const sources = await Promise.all(
    AGY_UNIFIED_LOGIN_FILES.map((name, i) =>
      i === 0 && !withToken ? Promise.resolve(null) : readOrNull(join(sourceDir, name))
    )
  )
  const [token] = sources
  if (token !== null && token.length === 0) {
    return 'rewriting'
  }
  if (marker === 'withToken' && token === null) {
    sources[1] = null
  }
  return sources
}

/** Writes the files `sources` holds into `folder`, each private (0600), the token first. */
async function writeAgyUnifiedLogin(
  folder: string,
  sources: (Buffer | null)[],
  marker: AgyUnifiedMarkerRule
): Promise<void> {
  for (let i = 0; i < AGY_UNIFIED_LOGIN_FILES.length; i += 1) {
    const contents = sources[i]
    if (contents !== null && (i === 0 || marker !== 'skip')) {
      await writeCopy(join(folder, AGY_UNIFIED_LOGIN_FILES[i]), contents)
    }
  }
}

/** Gives a fresh folder (a discovery home) a private copy of agy's unified login from
 *  `sourceDir`: its token only where `token` (agy keeps that login in files), its marker by
 *  `marker`. */
export async function copyAgyUnifiedLoginInto(
  folder: string,
  sourceDir: string,
  marker: AgyUnifiedMarkerRule,
  token: boolean
): Promise<void> {
  const sources = await readAgyUnifiedLoginSources(sourceDir, marker, token)
  if (sources !== 'rewriting') {
    await writeAgyUnifiedLogin(folder, sources, marker)
  }
}

/** Keeps `folder` holding a private copy of agy's unified token from `sourceDir`, none when it is
 *  missing or `google` is false, and its session marker by `marker`: on a file-store host
 *  (`withToken`) only beside the token, never created. True when the folder now matches; false
 *  keeps whatever was there. */
export async function syncAgyUnifiedLogin(
  folder: string,
  sourceDir: string,
  google: boolean,
  marker: 'withToken' | 'skip'
): Promise<boolean> {
  try {
    const sources = google
      ? await readAgyUnifiedLoginSources(sourceDir, marker)
      : AGY_UNIFIED_LOGIN_FILES.map(() => null)
    // An empty token is agy mid-rewrite, or a login agy can't use: no reason to fail the launch
    // (a naming home with a good legacy login would refuse to start), and no reason to replace a
    // good copy. A fresh folder ends up holding no unified login, as if agy had none.
    if (sources === 'rewriting') {
      return true
    }
    // Removed marker first, written token first: never a marker without its token.
    for (let i = AGY_UNIFIED_LOGIN_FILES.length - 1; i >= 0; i -= 1) {
      if (sources[i] === null && (i === 0 || marker !== 'skip')) {
        await rm(join(folder, AGY_UNIFIED_LOGIN_FILES[i]), {
          recursive: true,
          force: true,
          maxRetries: 3
        })
      }
    }
    await writeAgyUnifiedLogin(folder, sources, marker)
    return true
  } catch (error) {
    // The error only, never the files' contents.
    console.warn("[antigravity] agy's unified login not synced into the chat home:", error)
    return false
  }
}

/** What agy's unified login in `dir` looks like from outside, read without opening the token:
 *  `null` when there is no unified token. Changes whenever agy rewrites the token or its marker
 *  comes or goes. */
async function readAgyUnifiedLoginFingerprint(
  dir: string
): Promise<{ fingerprint: string; marker: boolean } | null> {
  const token = await stat(join(dir, ANTIGRAVITY_UNIFIED_TOKEN_FILE)).catch(() => null)
  if (!token) {
    return null
  }
  const marker = await stat(join(dir, ANTIGRAVITY_UNIFIED_SESSION_FILE)).then(
    () => true,
    () => false
  )
  const fingerprint = `unified:${token.ino}:${token.size}:${token.mtimeMs}:${marker ? 1 : 0}`
  return { fingerprint, marker }
}

/** Folds agy's unified login into its token file's snapshot, so the unified token's writes count as
 *  changes, and where it is agy's only file login (with its marker, without which agy can't sign
 *  in from it), it stands for it. */
export async function withAgyUnifiedLogin(
  dir: string,
  legacy: AgyLoginStoreSnapshot,
  grantIdOf: (raw: string) => string | null
): Promise<AgyLoginStoreSnapshot> {
  if (legacy.pending || legacy.contents === 'unreadable') {
    return legacy
  }
  const unified = await readAgyUnifiedLoginFingerprint(dir)
  if (!unified) {
    return legacy
  }
  if (legacy.contents !== 'none') {
    return { ...legacy, contents: `${legacy.contents}|${unified.fingerprint}` }
  }
  if (!unified.marker) {
    return legacy
  }
  const raw = await readAntigravityCredentialFile(join(dir, ANTIGRAVITY_UNIFIED_TOKEN_FILE)).catch(
    () => null
  )
  // A unified token in a format Orca can't attribute still counts as a stored login.
  const grantId = raw === null ? null : grantIdOf(raw)
  return { contents: unified.fingerprint, grantId, readable: grantId !== null, uncertain: false }
}
