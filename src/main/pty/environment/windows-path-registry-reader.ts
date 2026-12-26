import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ,
  type WindowsNativeRegistryModule,
  type WindowsNativeRegistryValue
} from '../../windows/windows-native-registry'

export type WindowsPathRegistryRead = {
  failed: boolean
  value: string | null
}

export type WindowsRegistryHiveRead = {
  ok: boolean
  values: Record<string, WindowsNativeRegistryValue | undefined> | null
}

export type WindowsEnvironmentRegistryHivesSnapshot = {
  hklm: WindowsRegistryHiveRead
  hkcu: WindowsRegistryHiveRead
  volatileKeys: ReadonlySet<string>
}

export const WINDOWS_ENVIRONMENT_REGISTRY_CACHE_TTL_MS = 30_000

const MACHINE_ENVIRONMENT_KEY = 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_ENVIRONMENT_KEY = 'Environment'
const VOLATILE_ENVIRONMENT_KEY = 'Volatile Environment'
const PATH_VALUE = 'Path'
// Defense-in-depth so HKLM's service USERNAME ("SYSTEM") never replaces the logon user.
const DEFAULT_VOLATILE_PROTECTED_KEYS = new Set(['USERNAME'])

type RegistryLoader = () => WindowsNativeRegistryModule

let registryLoaderOverride: RegistryLoader | null | undefined
let cachedHives: { readAt: number; snapshot: WindowsEnvironmentRegistryHivesSnapshot } | undefined
let cachedVolatileKeys: Set<string> | undefined

function readHive(
  registry: WindowsNativeRegistryModule,
  root: number,
  key: string
): WindowsRegistryHiveRead {
  try {
    const values = registry.getRegistryKey(root, key)
    if (values === null) {
      return { ok: true, values: null }
    }
    if (!values || typeof values !== 'object') {
      return { ok: false, values: null }
    }
    return { ok: true, values }
  } catch {
    return { ok: false, values: null }
  }
}

function readVolatileKeys(registry: WindowsNativeRegistryModule, useCache: boolean): Set<string> {
  if (useCache && cachedVolatileKeys) {
    return cachedVolatileKeys
  }
  const keys = new Set(DEFAULT_VOLATILE_PROTECTED_KEYS)
  try {
    const values = registry.getRegistryKey(registry.HK.CU, VOLATILE_ENVIRONMENT_KEY)
    if (values && typeof values === 'object') {
      for (const name of Object.keys(values)) {
        keys.add(name.toUpperCase())
      }
    }
  } catch {
    // Keep DEFAULT_VOLATILE_PROTECTED_KEYS when the volatile key cannot be read.
  }
  if (useCache) {
    cachedVolatileKeys = keys
  }
  return keys
}

function extractPathFromHive(hive: WindowsRegistryHiveRead): WindowsPathRegistryRead {
  if (!hive.ok) {
    return { failed: true, value: null }
  }
  if (!hive.values) {
    return { failed: false, value: '' }
  }
  const matchingEntry = Object.entries(hive.values).find(
    ([name]) => name.toLowerCase() === PATH_VALUE.toLowerCase()
  )
  if (!matchingEntry) {
    return { failed: false, value: '' }
  }
  const entry = matchingEntry[1]
  if (
    !entry ||
    (entry.type !== WINDOWS_REG_SZ && entry.type !== WINDOWS_REG_EXPAND_SZ) ||
    typeof entry.value !== 'string'
  ) {
    return { failed: true, value: null }
  }
  return { failed: false, value: entry.value }
}

export function invalidateWindowsEnvironmentRegistryCache(): void {
  cachedHives = undefined
}

/** Shared cached read of HKLM/HKCU environment hives and volatile keys; null when addon cannot load. */
export function readWindowsEnvironmentRegistryHives(options?: {
  forceRefresh?: boolean
  now?: number
  loader?: RegistryLoader
}): WindowsEnvironmentRegistryHivesSnapshot | null {
  const useCache = options?.loader === undefined
  const now = options?.now ?? Date.now()
  if (useCache) {
    if (registryLoaderOverride === null) {
      return null
    }
    if (
      !options?.forceRefresh &&
      cachedHives &&
      now - cachedHives.readAt < WINDOWS_ENVIRONMENT_REGISTRY_CACHE_TTL_MS
    ) {
      return cachedHives.snapshot
    }
  }
  const loader =
    options?.loader ??
    (registryLoaderOverride !== undefined ? registryLoaderOverride : loadWindowsNativeRegistry)
  if (!loader) {
    return null
  }
  let registry: WindowsNativeRegistryModule
  try {
    registry = loader()
  } catch {
    return null
  }
  const snapshot: WindowsEnvironmentRegistryHivesSnapshot = {
    hklm: readHive(registry, registry.HK.LM, MACHINE_ENVIRONMENT_KEY),
    hkcu: readHive(registry, registry.HK.CU, USER_ENVIRONMENT_KEY),
    volatileKeys: readVolatileKeys(registry, useCache)
  }
  if (useCache) {
    cachedHives = { readAt: now, snapshot }
  }
  return snapshot
}

/** Null when the native addon cannot load (an Orca server slot does not ship it). */
export function readWindowsPathRegistry(options?: {
  forceRefresh?: boolean
}): WindowsPathRegistryRead[] | null {
  const hives = readWindowsEnvironmentRegistryHives(options)
  if (hives === null) {
    return null
  }
  return [extractPathFromHive(hives.hklm), extractPathFromHive(hives.hkcu)]
}

export function __setWindowsRegistryReaderLoaderForTests(
  loader: RegistryLoader | null | undefined
): void {
  registryLoaderOverride = loader
  cachedHives = undefined
  cachedVolatileKeys = undefined
}
