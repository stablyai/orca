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

let nativeScannerDisabled = false
let cachedNativeScanner: string | null | undefined
let pendingNativeScanner: Promise<void> | null = null

/** Null once the lookup has answered; a child chosen earlier would miss the binary. */
export function prepareNativeScanner(
  host: NativeScannerHost,
  executable?: (path: string) => Promise<boolean> | boolean
): Promise<void> | null {
  if (cachedNativeScanner !== undefined) {
    return null
  }
  pendingNativeScanner ??= resolveNativeScanner(host, executable).then((path) => {
    cachedNativeScanner = path
  })
  return pendingNativeScanner
}

export function getNativeScanner(): string | null {
  return nativeScannerDisabled ? null : (cachedNativeScanner ?? null)
}

/** Stays on Node until restart once the native scanner cannot start or cannot serve a source. */
export function disableNativeScanner(): void {
  nativeScannerDisabled = true
}

export function isNativeScannerNeedsNode(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'needsNode'
  )
}

/** Stays on Node until restart when a native child misses its ready deadline. */
export function disableNativeScannerForChild(child: ChildProcess): void {
  if (nativeScannerChildren.has(child)) {
    disableNativeScanner()
  }
}

export function watchNativeScannerStart(child: ChildProcess): void {
  let started = false
  const failed = (): void => {
    if (!started) {
      disableNativeScanner()
    }
  }
  child.once('message', () => {
    started = true
  })
  // 'disconnect' can precede 'exit', and the client drops every listener on the first fault.
  child.once('error', failed).once('disconnect', failed).once('exit', failed)
}

export async function resolveNativeScanner(
  host: NativeScannerHost,
  executable: (path: string) => Promise<boolean> | boolean = canExecute
): Promise<string | null> {
  if (
    host.env.ORCA_USE_RUST_SCANNER !== '1' ||
    !host.desktop ||
    host.platform !== 'darwin' ||
    host.argv.includes('--serve')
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
