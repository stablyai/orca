import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { ORCAD_WINDOWS_REGISTRY_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { isBunCompiledExecutable } from '#shared/runtime/bun-compiled-executable'
import {
  installSiblingDir,
  installSiblingRequire,
  ORCA_APP_RESOURCES_PATH_ENV
} from '#shared/runtime/install-sibling-require'

export type WindowsNativeRegistryValue = {
  name?: unknown
  type?: unknown
  value?: unknown
}

export type WindowsNativeRegistryModule = {
  HK: { CU: number; LM: number }
  getRegistryKey: (
    root: number,
    path: string
  ) => Record<string, WindowsNativeRegistryValue | undefined> | null | undefined
  readLogonSid?: () => string | null
}

declare const __ORCA_BUN_AOT__: boolean | undefined

export const WINDOWS_REG_SZ = 1
export const WINDOWS_REG_EXPAND_SZ = 2
export const WINDOWS_REG_DWORD = 4
export const WINDOWS_REG_MULTI_SZ = 7

let cachedRequireFromMain: NodeRequire | undefined
function getRequireFromMain(): NodeRequire {
  cachedRequireFromMain ??= installSiblingRequire(__filename)
  return cachedRequireFromMain
}

/** Must match native/windows-registry/index.js, which the raw staged binding has no copy of. */
export const WINDOWS_REGISTRY_CONTRACT_VERSION = 2
const HK = { CU: 0x80000001, LM: 0x80000002 }

type RawWindowsRegistryBinding = {
  contractVersion?: unknown
  logonSid?: () => string | null
  getKey?: (root: number, path: string) => (WindowsNativeRegistryValue & { name: string })[] | null
}

/** The package's own wrapper, for the raw binding an orcad slot stages beside its entry. */
export function wrapStagedWindowsRegistry(
  raw: RawWindowsRegistryBinding
): WindowsNativeRegistryModule {
  const getKey = raw.getKey
  if (typeof getKey !== 'function' || raw.contractVersion !== WINDOWS_REGISTRY_CONTRACT_VERSION) {
    // A stale binding returns null for unreadable keys, which readers would take as absent.
    throw Object.assign(new Error(`Stale staged ${ORCAD_WINDOWS_REGISTRY_FILENAME}: rebuild it`), {
      code: 'ERR_ORCA_STALE_NATIVE_ADDON'
    })
  }
  return {
    HK,
    readLogonSid: () => raw.logonSid?.() ?? null,
    getRegistryKey: (root, path) => {
      const values = getKey(root, path)
      if (!values) {
        return null
      }
      const byName: Record<string, WindowsNativeRegistryValue | undefined> = Object.create(null)
      for (const value of values) {
        byName[value.name] = value
      }
      return byName
    }
  }
}

let staged: { registry: WindowsNativeRegistryModule | null } | { error: unknown } | undefined

function isModuleNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND'
}

/** Null when nothing is staged (the desktop app); throws, every call, for a staged binding that won't load. */
function loadStagedWindowsRegistry(): WindowsNativeRegistryModule | null {
  if (process.platform !== 'win32' && typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return null
  }
  if (staged === undefined) {
    try {
      // An orcad slot ships the binding beside its entry, and no node_modules/@orca package.
      const path = join(installSiblingDir(__dirname), ORCAD_WINDOWS_REGISTRY_FILENAME)
      staged = { registry: wrapStagedWindowsRegistry(getRequireFromMain()(path)) }
    } catch (error) {
      staged = isModuleNotFound(error) ? { registry: null } : { error }
    }
  }
  if ('error' in staged) {
    throw staged.error
  }
  return staged.registry
}

/**
 * Where the app's own package may resolve: resourcesPath (as launched), and the root above this
 * module's out/ or src/. That one comes from `__dirname`, so it is real: inside a packaged app it
 * is resources\app.asar, whose parent (the real resources dir, holding the unpacked node_modules)
 * is trusted too, for installs launched through a junction or symlink.
 */
export function windowsRegistryAppRoots(
  moduleDir: string,
  resourcesPath: string | undefined
): string[] {
  const parts = moduleDir.split(/[\\/]/)
  const at = Math.max(parts.lastIndexOf('out'), parts.lastIndexOf('src'))
  const root = at > 0 ? parts.slice(0, at).join(sep) || sep : null
  const asar = root !== null && /^app\.asar(?:\.unpacked)?$/.test(basename(root))
  return [
    ...(resourcesPath ? [resourcesPath] : []),
    ...(root ? [root] : []),
    ...(root && asar ? [dirname(root)] : [])
  ]
}

function appResourcesPathFromEnv(): string | undefined {
  const resources = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim()
  return resources && isAbsolute(resources) ? resources : undefined
}

function appRoots(): string[] {
  // Electron only, so not on Node's Process type; desktop Bun AOT passes ORCA_APP_RESOURCES_PATH.
  const resources =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : appResourcesPathFromEnv()
  return windowsRegistryAppRoots(__dirname, resources)
}

/**
 * As the security addon's loader: a package resolved outside the app may be another user's.
 * `require.resolve` already returns the real path, and `__dirname` (so the checkout root) is real.
 */
export function trustedWindowsRegistryPackagePath(
  resolved: string,
  roots: readonly string[]
): string {
  for (const root of roots) {
    const fromRoot = relative(root, resolved)
    if (fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)) {
      return resolved
    }
  }
  throw new Error(`refusing @orca/windows-registry outside the app: ${resolved}`)
}

let packaged: WindowsNativeRegistryModule | undefined

export function loadWindowsNativeRegistry(): WindowsNativeRegistryModule {
  if (process.platform !== 'win32' && typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    throw new Error('Windows native registry is only available on win32')
  }
  const registry = loadStagedWindowsRegistry()
  if (registry) {
    return registry
  }
  // Orcad slots always ship the raw binding beside the binary; desktop Bun AOT passes
  // ORCA_APP_RESOURCES_PATH so packaged @orca/windows-registry stays pinned inside the app.
  if (
    process.env.ORCA_ORCAD_SLOT_BUNDLE === '1' ||
    (isBunCompiledExecutable() && !appResourcesPathFromEnv())
  ) {
    throw new Error(`This orcad slot is missing ${ORCAD_WINDOWS_REGISTRY_FILENAME}; reinstall it`)
  }
  // Non-Windows installs omit this optional dependency; resolve it only when called.
  if (!packaged) {
    const req = getRequireFromMain()
    const path = trustedWindowsRegistryPackagePath(
      req.resolve('@orca/windows-registry'),
      appRoots()
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the package's index.d.ts is this shape.
    packaged = req(path) as WindowsNativeRegistryModule
  }
  return packaged
}
