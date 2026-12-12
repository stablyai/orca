// Newer agy builds on a file-backed host (SSH, WSL, containers, Linux without a session bus) keep
// their Google login as `antigravity-oauth-token-unified`, beside a 0-byte
// `antigravity-oauth-token-unified-session` marker, instead of (or as well as) the legacy
// `antigravity-oauth-token`. agy reads both from the app data folder it runs with and silently
// signs in only when both are there, so every isolated home needs a copy of each that exists.

import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgyLoginStoreSnapshot } from './agy-login-store-snapshot'
import { readAntigravityCredentialFile } from './native-file-credentials'

export const AGY_UNIFIED_LOGIN_FILE = 'antigravity-oauth-token-unified'
export const AGY_UNIFIED_SESSION_MARKER = 'antigravity-oauth-token-unified-session'
/** The token first, so an agy that finds the marker also finds the token beside it. */
export const AGY_UNIFIED_LOGIN_FILES: readonly string[] = [
  AGY_UNIFIED_LOGIN_FILE,
  AGY_UNIFIED_SESSION_MARKER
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
  await writeFile(temp, contents, { mode: 0o600 })
  await rename(temp, file).catch(async (error: unknown) => {
    await rm(temp, { force: true })
    throw error
  })
}

/** Keeps `folder` holding a private copy of each unified login file agy has in `sourceDir`, and
 *  none of those it doesn't have; none at all when `google` is false. A marker that is absent is
 *  never created. True when the folder now matches; false keeps whatever was there. */
export async function syncAgyUnifiedLogin(
  folder: string,
  sourceDir: string,
  google: boolean
): Promise<boolean> {
  try {
    const sources = google
      ? await Promise.all(AGY_UNIFIED_LOGIN_FILES.map((name) => readOrNull(join(sourceDir, name))))
      : AGY_UNIFIED_LOGIN_FILES.map(() => null)
    const [token] = sources
    // agy truncates, then writes: an empty token is mid-rewrite and must not replace a good copy.
    if (token !== null && token.length === 0) {
      return false
    }
    // Removed marker first, written token first: never a marker without its token.
    for (let i = AGY_UNIFIED_LOGIN_FILES.length - 1; i >= 0; i -= 1) {
      if (sources[i] === null) {
        await rm(join(folder, AGY_UNIFIED_LOGIN_FILES[i]), { force: true, maxRetries: 3 })
      }
    }
    for (let i = 0; i < AGY_UNIFIED_LOGIN_FILES.length; i += 1) {
      const contents = sources[i]
      if (contents !== null) {
        await writeCopy(join(folder, AGY_UNIFIED_LOGIN_FILES[i]), contents)
      }
    }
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
async function readAgyUnifiedLoginFingerprint(dir: string): Promise<string | null> {
  const token = await stat(join(dir, AGY_UNIFIED_LOGIN_FILE)).catch(() => null)
  if (!token) {
    return null
  }
  const marker = await stat(join(dir, AGY_UNIFIED_SESSION_MARKER)).then(
    () => 1,
    () => 0
  )
  return `unified:${token.ino}:${token.size}:${token.mtimeMs}:${marker}`
}

/** Folds agy's unified login into its token file's snapshot, so the unified token's writes count as
 *  changes, and where it is agy's only file login, it stands for it. */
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
    return { ...legacy, contents: `${legacy.contents}|${unified}` }
  }
  const raw = await readAntigravityCredentialFile(join(dir, AGY_UNIFIED_LOGIN_FILE)).catch(
    () => null
  )
  // A unified token in a format Orca can't attribute still counts as a stored login.
  const grantId = raw === null ? null : grantIdOf(raw)
  return { contents: unified, grantId, readable: grantId !== null, uncertain: false }
}
