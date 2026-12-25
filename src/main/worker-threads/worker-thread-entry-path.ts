import { basename, dirname, isAbsolute, join, posix, win32 } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  isBunAotExecutable,
  isBunCompiledExecutable,
  isBunVirtualPath
} from '../../shared/runtime/bun-compiled-executable'

declare const __ORCA_BUNDLED_AOT_WORKERS__: boolean | undefined
declare const __ORCA_DESKTOP_AOT_CORE_WORKERS__: Readonly<Record<string, string>> | undefined

/** Repo-relative `.js` paths bundled into desktop `orca-runtime` beside `Bun.main`. */
export const BUNDLED_BUN_AOT_WORKER_ENTRIES: Readonly<Record<string, string>> = {
  'usage-scan-worker-entry.js': 'src/main/usage/scan-worker/usage-scan-worker-entry.js',
  'session-search-worker-entry.js':
    'src/main/ai-vault-search/worker/session-search-worker-entry.js',
  'foreign-sqlite-reader-entry.js':
    'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.js',
  'journal-sql-reader-entry.js':
    'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.js',
  'worktree-catalog-worker-entry.js':
    'src/main/workspaces/catalog/worker/worktree-catalog-worker-entry.js',
  'workspace-space-scan-worker-entry.js':
    'src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.js',
  'claude-conversation-fork-worker-entry.js':
    'src/main/claude/transcripts/claude-conversation-fork-worker-entry.js',
  // Only the dev `--core` build defines these; the shipped runtime does not contain the core.
  ...(typeof __ORCA_DESKTOP_AOT_CORE_WORKERS__ === 'object'
    ? __ORCA_DESKTOP_AOT_CORE_WORKERS__
    : {})
}

function readBunMain(): string | undefined {
  const bun: unknown = Object.getOwnPropertyDescriptor(globalThis, 'Bun')?.value
  if (typeof bun === 'object' && bun !== null && 'main' in bun && typeof bun.main === 'string') {
    return bun.main
  }
  return undefined
}

const BUN_VIRTUAL_ROOT_RE =
  /^(\/\$bunfs\/root|(?:\\\\\?\\)?[A-Za-z]:[\\/](?:~BUN|\$bunfs)[\\/]root)(?:[\\/]|$)/i

export function resolveBundledBunAotWorkerPath(
  entryFileName: string,
  options: { hasBundledWorkers?: boolean; bunMain?: string | undefined } = {}
): string | null {
  const hasBundledWorkers =
    options.hasBundledWorkers ??
    (isBunAotExecutable() &&
      typeof __ORCA_BUNDLED_AOT_WORKERS__ === 'boolean' &&
      __ORCA_BUNDLED_AOT_WORKERS__)
  if (!hasBundledWorkers) {
    return null
  }
  const key = basename(entryFileName)
  const relativePath = Object.hasOwn(BUNDLED_BUN_AOT_WORKER_ENTRIES, key)
    ? BUNDLED_BUN_AOT_WORKER_ENTRIES[key]
    : undefined
  if (!relativePath) {
    return null
  }
  const bunMain = options.bunMain ?? readBunMain()
  if (!bunMain || !isBunVirtualPath(bunMain)) {
    return null
  }
  // Under --compile --aot, Bun.main keeps its repo subpath while worker entries sit at the virtual root.
  const virtualRoot = BUN_VIRTUAL_ROOT_RE.exec(bunMain)?.[1] ?? dirname(bunMain)
  return bunMain.includes('\\')
    ? win32.join(virtualRoot, relativePath)
    : posix.join(virtualRoot, relativePath)
}

/** Keep this reachable from plain-Node entries; the build guard rejects Electron imports here. */
export type WorkerEntryLayout = {
  isPackaged: boolean
  /** Undefined on a non-Electron host: `process.resourcesPath` is Electron-only. */
  resourcesPath: string | undefined
  moduleDir: string
}

export function resolveWorkerThreadEntryPath(
  layout: WorkerEntryLayout,
  entryFileName: string
): string {
  const bundledAotPath = resolveBundledBunAotWorkerPath(entryFileName)
  if (bundledAotPath) {
    return bundledAotPath
  }
  // Plain-Node orcad can be packaged without Electron resources; its workers live beside the module.
  if (layout.isPackaged && layout.resourcesPath) {
    return join(layout.resourcesPath, 'app.asar', 'out', 'main', entryFileName)
  }
  return join(layout.moduleDir, entryFileName)
}

// The build's `chunkFileNames` folder; worker entries sit one level up, beside the main entry.
const SHARED_CHUNK_DIR_NAME = 'chunks'

/** A caller bundled into a shared chunk sees `out/main/chunks` as its `__dirname`. */
export function resolveMainBundleDir(moduleDir: string): string {
  return basename(moduleDir) === SHARED_CHUNK_DIR_NAME ? dirname(moduleDir) : moduleDir
}

export function currentWorkerEntryLayout(moduleDir: string): WorkerEntryLayout {
  const appPath = hasAppEnvironment() ? getAppEnvironment().getAppPath() : ''
  return {
    isPackaged: hasAppEnvironment() && getAppEnvironment().isPackaged(),
    // A profile app's loader runs the default app's app.asar, so the folder of the app path holds
    // the workers; in every other app it is process.resourcesPath.
    resourcesPath:
      basename(appPath) === 'app.asar'
        ? dirname(appPath)
        : 'resourcesPath' in process && typeof process.resourcesPath === 'string'
          ? process.resourcesPath
          : undefined,
    moduleDir: isBunCompiledExecutable()
      ? dirname(process.execPath)
      : resolveMainBundleDir(moduleDir)
  }
}

/**
 * Checkout root for dev-only helper lookups, or null. Never process.cwd(): a cloned repo could plant
 * native/... there. Only an unpackaged `<checkout>/out/main` bundle or dev core build qualifies, so orcad
 * installs and app-less children of a packaged app (isPackaged is false without an AppEnvironment) get none.
 */
export function resolveDevCheckoutRoot(layout: WorkerEntryLayout): string | null {
  if (layout.isPackaged || /[\\/]app\.asar(\.unpacked)?([\\/]|$)/.test(layout.moduleDir)) {
    return null
  }
  const outDir = dirname(layout.moduleDir)
  if (
    ['main', 'desktop-bun-aot-core'].includes(basename(layout.moduleDir)) &&
    basename(outDir) === 'out'
  ) {
    return dirname(outDir)
  }
  // Unbundled source runs (Vitest/tsx) execute from `<checkout>/src/main/...`, never packaged installs.
  const srcMainMatch = /^(.*)[\\/]src[\\/]main(?:[\\/]|$)/.exec(layout.moduleDir)
  return srcMainMatch?.[1] || null
}

/**
 * Directory of the plain-Node/Bun entry script, or null. Electron's argv[1] is a user argument
 * (a flag, URL or opened path), and a relative value would resolve against process.cwd().
 */
export function resolveEntryScriptDir(
  scriptArg: string | undefined = process.argv[1],
  isElectron: boolean = typeof process.versions.electron === 'string'
): string | null {
  if (isElectron || !scriptArg || !isAbsolute(scriptArg) || isBunVirtualPath(scriptArg)) {
    return null
  }
  return dirname(scriptArg)
}
