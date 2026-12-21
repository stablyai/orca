import { isValidEnvironmentVariableName } from '../../../shared/shell/launch/environment-overlay'
import { expandWindowsEnvironmentVariablesWithLookup } from '../../../shared/shell/launch/windows-environment-expansion'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ,
  type WindowsNativeRegistryModule,
  type WindowsNativeRegistryValue
} from '../../windows/windows-native-registry'

const MACHINE_ENVIRONMENT_KEY = 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_ENVIRONMENT_KEY = 'Environment'
const VOLATILE_ENVIRONMENT_KEY = 'Volatile Environment'

// Path is owned by windows-environment-path.ts and mergeWindowsPathSegments.
const SKIPPED_REGISTRY_ENV_KEYS = new Set(['PATH'])
// Defense-in-depth so HKLM's service USERNAME ("SYSTEM") never replaces the logon user.
const DEFAULT_VOLATILE_PROTECTED_KEYS = new Set(['USERNAME'])

type RegistryLoader = () => WindowsNativeRegistryModule

type RegistryEnvEntry = { name: string; upper: string; value: string; expand: boolean }
type HiveReadResult = { ok: boolean; entries: RegistryEnvEntry[] }

export type WindowsRegistryEnvironmentOptions = {
  platform?: NodeJS.Platform
  explicitEnv?: Readonly<Record<string, string | undefined>>
  loader?: RegistryLoader
}

let registryLoaderOverride: RegistryLoader | null | undefined
let moduleKnownPersistedKeys: Set<string> | undefined
let moduleBaselineValues: Map<string, string> | undefined
let moduleVolatileKeys: Set<string> | undefined

// Require the worker global too: leaked VITEST=true must not disable reads in real apps.
function isVitestWorker(): boolean {
  return process.env.VITEST === 'true' && '__vitest_worker__' in globalThis
}

function loadRegistry(options?: { loader?: RegistryLoader }): {
  registry: WindowsNativeRegistryModule
  useModuleState: boolean
} | null {
  const useModuleState = options?.loader === undefined
  const loader = !useModuleState
    ? options.loader
    : registryLoaderOverride !== undefined
      ? registryLoaderOverride
      : isVitestWorker()
        ? null
        : loadWindowsNativeRegistry
  if (!loader) {
    return null
  }
  try {
    return { registry: loader(), useModuleState }
  } catch {
    return null
  }
}

function isReadableStringEntry(
  entry: WindowsNativeRegistryValue | undefined
): entry is { type: number; value: string } {
  return (
    Boolean(entry) &&
    (entry?.type === WINDOWS_REG_SZ || entry?.type === WINDOWS_REG_EXPAND_SZ) &&
    typeof entry.value === 'string'
  )
}

function readHive(
  registry: WindowsNativeRegistryModule,
  root: number,
  key: string
): HiveReadResult {
  try {
    const values = registry.getRegistryKey(root, key)
    if (values === null) {
      return { ok: true, entries: [] }
    }
    if (!values || typeof values !== 'object') {
      return { ok: false, entries: [] }
    }
    const entries: RegistryEnvEntry[] = []
    for (const [name, entry] of Object.entries(values)) {
      if (!isValidEnvironmentVariableName(name)) {
        continue
      }
      const upper = name.toUpperCase()
      if (SKIPPED_REGISTRY_ENV_KEYS.has(upper) || !isReadableStringEntry(entry)) {
        continue
      }
      entries.push({
        name,
        upper,
        value: entry.value,
        expand: entry.type === WINDOWS_REG_EXPAND_SZ
      })
    }
    return { ok: true, entries }
  } catch {
    return { ok: false, entries: [] }
  }
}

function readVolatileKeys(
  registry: WindowsNativeRegistryModule,
  useModuleState: boolean
): Set<string> {
  if (useModuleState && moduleVolatileKeys) {
    return moduleVolatileKeys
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
  if (useModuleState) {
    moduleVolatileKeys = keys
  }
  return keys
}

function readMergedRegistrySnapshot(
  registry: WindowsNativeRegistryModule,
  useModuleState: boolean
) {
  const hklm = readHive(registry, registry.HK.LM, MACHINE_ENVIRONMENT_KEY)
  const hkcu = readHive(registry, registry.HK.CU, USER_ENVIRONMENT_KEY)
  const volatileKeys = readVolatileKeys(registry, useModuleState)
  const merged = new Map<string, RegistryEnvEntry>()
  for (const entry of hklm.entries) {
    if (!volatileKeys.has(entry.upper)) {
      merged.set(entry.upper, entry)
    }
  }
  for (const entry of hkcu.entries) {
    merged.set(entry.upper, entry)
  }
  return { hklmOk: hklm.ok, hkcuOk: hkcu.ok, volatileKeys, merged }
}

function resolveMergedRegistryValues(
  merged: Map<string, RegistryEnvEntry>,
  baseEnv: NodeJS.ProcessEnv
): Map<string, string> {
  const inheritedLookup = new Map<string, string>()
  for (const key of Object.keys(baseEnv)) {
    const upper = key.toUpperCase()
    const value = baseEnv[key]
    if (typeof value === 'string' && !inheritedLookup.has(upper)) {
      inheritedLookup.set(upper, value)
    }
  }

  const expandedCache = new Map<string, string>()
  const visiting = new Set<string>()
  const resolveValue = (upper: string): { value: string | undefined; cyclic: boolean } => {
    const entry = merged.get(upper)
    if (!entry) {
      return { value: inheritedLookup.get(upper), cyclic: false }
    }
    if (!entry.expand) {
      return { value: entry.value, cyclic: false }
    }
    const cached = expandedCache.get(upper)
    if (cached !== undefined) {
      return { value: cached, cyclic: false }
    }
    if (visiting.has(upper)) {
      return { value: undefined, cyclic: true }
    }
    visiting.add(upper)
    let cyclic = false
    const expanded = expandWindowsEnvironmentVariablesWithLookup(entry.value, (ref) => {
      const resolved = resolveValue(ref.toUpperCase())
      if (resolved.cyclic) {
        cyclic = true
      }
      return resolved.value
    })
    visiting.delete(upper)
    if (!cyclic) {
      expandedCache.set(upper, expanded)
    }
    return { value: expanded, cyclic }
  }

  const resolvedValues = new Map<string, string>()
  for (const [upper, entry] of merged) {
    resolvedValues.set(upper, resolveValue(upper).value ?? entry.value)
  }
  return resolvedValues
}

function recordKnownPersistedKeys(merged: Map<string, RegistryEnvEntry>): void {
  // Retain every key ever seen so subsequent spawns copying frozen process.env still delete removed ones.
  const known = moduleKnownPersistedKeys ?? new Set<string>()
  for (const upper of merged.keys()) {
    known.add(upper)
  }
  moduleKnownPersistedKeys = known
}

/** Captures startup registry keys and expanded values so later additions, changes, and deletions are detected. */
export function primeWindowsEnvironmentRegistryBaseline(options?: {
  platform?: NodeJS.Platform
  loader?: RegistryLoader
  env?: NodeJS.ProcessEnv
}): void {
  if ((options?.platform ?? process.platform) !== 'win32') {
    return
  }
  const loaded = loadRegistry(options)
  if (!loaded) {
    return
  }
  const snapshot = readMergedRegistrySnapshot(loaded.registry, loaded.useModuleState)
  if (loaded.useModuleState && snapshot.hklmOk && snapshot.hkcuOk) {
    moduleBaselineValues = resolveMergedRegistryValues(snapshot.merged, options?.env ?? process.env)
    recordKnownPersistedKeys(snapshot.merged)
  }
}

/** Refreshes added, changed, and deleted Windows registry env vars onto an inherited env block. */
export function applyWindowsRegistryEnvironment(
  env: NodeJS.ProcessEnv,
  options?: WindowsRegistryEnvironmentOptions
): void {
  if ((options?.platform ?? process.platform) !== 'win32') {
    return
  }
  const loaded = loadRegistry(options)
  if (!loaded) {
    return
  }
  try {
    const { hklmOk, hkcuOk, volatileKeys, merged } = readMergedRegistrySnapshot(
      loaded.registry,
      loaded.useModuleState
    )
    if (loaded.useModuleState && hklmOk && hkcuOk) {
      if (moduleKnownPersistedKeys) {
        const deletedUppers = new Set<string>()
        for (const upper of moduleKnownPersistedKeys) {
          if (!merged.has(upper) && !volatileKeys.has(upper)) {
            deletedUppers.add(upper)
          }
        }
        if (deletedUppers.size > 0) {
          for (const key of Object.keys(env)) {
            if (deletedUppers.has(key.toUpperCase())) {
              delete env[key]
            }
          }
        }
      }
      recordKnownPersistedKeys(merged)
    }

    const existingKeysByUpper = new Map<string, string[]>()
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase()
      const keys = existingKeysByUpper.get(upper)
      if (keys) {
        keys.push(key)
      } else {
        existingKeysByUpper.set(upper, [key])
      }
    }

    const explicitKeysByUpper = new Map<string, string>()
    for (const [key, value] of Object.entries(options?.explicitEnv ?? {})) {
      const upper = key.toUpperCase()
      if (value !== undefined && !explicitKeysByUpper.has(upper)) {
        explicitKeysByUpper.set(upper, key)
      }
    }

    const resolvedValues = resolveMergedRegistryValues(merged, env)
    for (const [upper, entry] of merged) {
      // Never let HKLM replace an inherited value when HKCU could not be read.
      if (!hkcuOk && existingKeysByUpper.has(upper)) {
        continue
      }
      const finalValue = resolvedValues.get(upper) ?? entry.value
      // Keep launch-time inherited overrides while the persisted value matches startup baseline.
      if (
        loaded.useModuleState &&
        existingKeysByUpper.has(upper) &&
        moduleBaselineValues !== undefined &&
        moduleBaselineValues.get(upper) === finalValue
      ) {
        continue
      }
      const existingKeys = existingKeysByUpper.get(upper) ?? []
      const targetKey = explicitKeysByUpper.get(upper) ?? existingKeys[0] ?? entry.name
      for (const key of existingKeys) {
        delete env[key]
      }
      env[targetKey] = finalValue
    }

    if (loaded.useModuleState && hklmOk && hkcuOk && moduleBaselineValues === undefined) {
      moduleBaselineValues = resolvedValues
    }
  } catch {
    // Registry refresh is best-effort and must never abort PTY creation.
  }
}

export function __setWindowsEnvironmentRegistryLoaderForTests(
  loader: RegistryLoader | null | undefined
): void {
  registryLoaderOverride = loader
  moduleKnownPersistedKeys = undefined
  moduleBaselineValues = undefined
  moduleVolatileKeys = undefined
}
