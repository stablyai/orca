// `agy login` keeps a second, "unified" Google login beside the one `agy acp --login` writes: on
// macOS under its own keychain account. agy reads it only where a 0-byte session flag sits in the
// app data folder it runs with, so every folder Orca runs agy in needs the flag too.

import { lstat, open, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readAntigravityKeyringFallback } from './native-credential-backend'
import { forcesAntigravityFileStore } from './native-file-credentials'
import {
  hasAntigravityMacOSCredential,
  type AntigravityMacOSCredentialTarget
} from './native-macos-credentials'

export const AGY_UNIFIED_SESSION_FLAG = 'antigravity-oauth-token-unified-session'
export const AGY_UNIFIED_KEYCHAIN_TARGET: AntigravityMacOSCredentialTarget = {
  service: 'gemini',
  account: 'antigravity-unified'
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Where agy keeps its login in the macOS keychain: not a file-store launch, nor agy's hour on its
 *  token file after a keyring timeout. */
export async function isAgyMacKeychainHost(
  userHome: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  return (
    process.platform === 'darwin' &&
    !forcesAntigravityFileStore(env) &&
    (await readAntigravityKeyringFallback(userHome)) !== 'active'
  )
}

async function readUnifiedLogin(userHome: string): Promise<'active' | 'inactive' | 'unknown'> {
  const own = join(userHome, '.gemini', 'antigravity-cli')
  // A legacy login wins, as selecting a saved account writes one: its token file or keychain item.
  if (
    !(await exists(join(own, AGY_UNIFIED_SESSION_FLAG))) ||
    (await exists(join(own, 'antigravity-oauth-token')))
  ) {
    return 'inactive'
  }
  try {
    if (await hasAntigravityMacOSCredential()) {
      return 'inactive'
    }
    return (await hasAntigravityMacOSCredential(AGY_UNIFIED_KEYCHAIN_TARGET))
      ? 'active'
      : 'inactive'
  } catch {
    return 'unknown'
  }
}

/** Whether agy on its own home signs in from the unified keychain login alone, read from keychain
 *  attributes so macOS asks for no access. `unknown`: the keychain didn't answer. */
export async function agyKeychainUnifiedLogin(
  userHome: string,
  env: NodeJS.ProcessEnv
): Promise<'active' | 'inactive' | 'unknown'> {
  return (await isAgyMacKeychainHost(userHome, env)) ? readUnifiedLogin(userHome) : 'inactive'
}

async function createFlag(path: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Exclusive, so a link planted at the path is never written through.
      await (await open(path, 'wx', 0o600)).close()
      return
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
      if ((await lstat(path)).isFile()) {
        return
      }
      await rm(path, { recursive: true, force: true })
    }
  }
  throw new Error('the session flag path could not be replaced')
}

/** Keeps `folder`, an app data folder Orca runs agy with, holding the session flag only while a
 *  Google chat signs in from the unified keychain login; an unanswered keychain keeps the folder
 *  as it is. File-store hosts are left alone. Never fails the launch. */
export async function syncAgyUnifiedSessionFlag(
  folder: string,
  userHome: string,
  google: boolean,
  env: NodeJS.ProcessEnv
): Promise<void> {
  try {
    if (!(await isAgyMacKeychainHost(userHome, env))) {
      return
    }
    const login = google ? await readUnifiedLogin(userHome) : 'inactive'
    const flag = join(folder, AGY_UNIFIED_SESSION_FLAG)
    if (login === 'active') {
      await createFlag(flag)
    } else if (login === 'inactive') {
      // A flag left beside a legacy login makes agy ignore that login.
      await rm(flag, { recursive: true, force: true })
    }
  } catch (error) {
    console.warn("[antigravity] agy's unified session flag not synced:", folder, error)
  }
}
