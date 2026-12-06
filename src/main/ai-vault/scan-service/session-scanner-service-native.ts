import type { ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiVaultScanOptions } from '../session-scanner-types'

export const nativeScannerChildren = new WeakSet<ChildProcess>()

type NativeScannerHost = {
  platform: NodeJS.Platform
  arch: string
  desktop: boolean
  packaged: boolean
  appPath: string
  resourcesPath?: string
  release: string
  argv: readonly string[]
  env: NodeJS.ProcessEnv
}

async function canExecute(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

let cachedNativeScanner: string | null | undefined
let pendingNativeScanner: Promise<string | null> | null = null

export async function resolveNativeScanner(
  host: NativeScannerHost,
  executable: (path: string) => Promise<boolean> | boolean = canExecute
): Promise<string | null> {
  if (
    host.env.ORCA_USE_RUST_SCANNER !== '1' ||
    !host.desktop ||
    (host.platform !== 'darwin' && host.platform !== 'linux') ||
    host.argv.includes('--serve') ||
    (host.platform === 'linux' &&
      (host.env.WSL_DISTRO_NAME || host.env.WSL_INTEROP || /microsoft/i.test(host.release)))
  ) {
    return null
  }
  const name = 'orca-session-scanner'
  const path = host.packaged
    ? host.resourcesPath && join(host.resourcesPath, 'bin', name)
    : join(host.appPath, 'native', name, '.build', `${host.platform}-${host.arch}`, name)
  return path && (await executable(path)) ? path : null
}

type NativeScannerRoots = Pick<
  AiVaultScanOptions,
  | 'claudeProjectsDir'
  | 'codexSessionsDir'
  | 'geminiSessionsDir'
  | 'antigravityBrainDir'
  | 'antigravityAppHome'
  | 'includeAntigravityIdeSessions'
  | 'piSessionsDir'
  | 'ompSessionsDir'
  | 'opencodeDbPaths'
  | 'opencodeStorageDir'
  | 'orcaJournalDbPath'
> & {
  wslHomeDirs?: readonly unknown[]
  wslOpenCodeReaders?: readonly unknown[]
  devinAccountCliDirs?: readonly unknown[]
}

export function supportsNativeScannerRoots(roots: NativeScannerRoots | null | undefined): boolean {
  if (!roots) {
    return true
  }
  const hasItems = (value: readonly unknown[] | undefined): boolean =>
    Array.isArray(value) && value.length > 0
  return !(
    hasItems(roots.wslHomeDirs) ||
    hasItems(roots.wslOpenCodeReaders) ||
    hasItems(roots.devinAccountCliDirs)
  )
}

export function getCachedNativeScanner(host: NativeScannerHost): string | null {
  if (cachedNativeScanner !== undefined) {
    return cachedNativeScanner
  }
  if (!pendingNativeScanner) {
    pendingNativeScanner = resolveNativeScanner(host).then((resolved) => {
      cachedNativeScanner = resolved
      pendingNativeScanner = null
      return resolved
    })
  }
  return null
}
