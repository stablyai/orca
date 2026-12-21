import { isValidEnvironmentVariableName } from '../../../shared/shell/launch/environment-overlay'
import {
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ,
  type WindowsNativeRegistryModule,
  type WindowsNativeRegistryValue
} from '../../windows/windows-native-registry'
import {
  resolveMergedRegistryValues,
  type WindowsRegistryEnvEntry,
  type WindowsRegistryHiveEntries
} from './windows-environment-registry-expansion'
import {
  __setWindowsRegistryReaderLoaderForTests,
  readWindowsEnvironmentRegistryHives,
  type WindowsRegistryHiveRead
} from './windows-path-registry-reader'

// Path is owned by windows-environment-path.ts; TEMP/TMP keep Windows' 8.3 short paths.
const SKIPPED_REGISTRY_ENV_KEYS = new Set(['PATH', 'TEMP', 'TMP'])
const HKCU_PROTECTED_KEYS = new Set(['USERNAME'])
const INDEXED_GIT_CONFIG_ENV_KEY_RE = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/

type RegistryLoader = () => WindowsNativeRegistryModule

export type WindowsRegistryEnvironmentOptions = {
  platform?: NodeJS.Platform
  explicitEnv?: Readonly<Record<string, string | undefined>>
  loader?: RegistryLoader
  forceRefresh?: boolean
  now?: number
}

let registryLoaderOverride: RegistryLoader | null | undefined
let moduleKnownPersistedKeys: Set<string> | undefined
let moduleBaselineValues: Map<string, string> | undefined

// Require the worker global too: leaked VITEST=true must not disable reads in real apps.
function isVitestWorker(): boolean {
  return process.env.VITEST === 'true' && '__vitest_worker__' in globalThis
}

function isReadableStringEntry(
  entry: WindowsNativeRegistryValue | undefined
): entry is { type: number; value: string } {
  return (
    !!entry &&
    (entry.type === WINDOWS_REG_SZ || entry.type === WINDOWS_REG_EXPAND_SZ) &&
    typeof entry.value === 'string'
  )
}

function parseHiveEntries(
  hive: WindowsRegistryHiveRead,
  protectedKeys?: ReadonlySet<string>
): Map<string, WindowsRegistryEnvEntry> {
  const entries = new Map<string, WindowsRegistryEnvEntry>()
  if (!hive.ok || !hive.values) {
    return entries
  }
  for (const [name, entry] of Object.entries(hive.values)) {
    const upper = name.toUpperCase()
    if (
      !isValidEnvironmentVariableName(name) ||
      SKIPPED_REGISTRY_ENV_KEYS.has(upper) ||
      protectedKeys?.has(upper) ||
      !isReadableStringEntry(entry)
    ) {
      continue
    }
    entries.set(upper, {
      name,
      upper,
      value: entry.value,
      expand: entry.type === WINDOWS_REG_EXPAND_SZ
    })
  }
  return entries
}

function readSnapshot(options?: WindowsRegistryEnvironmentOptions): {
  hklmOk: boolean
  hkcuOk: boolean
  volatileKeys: ReadonlySet<string>
  hives: WindowsRegistryHiveEntries
  merged: Map<string, WindowsRegistryEnvEntry>
  useModuleState: boolean
} | null {
  const useModuleState = options?.loader === undefined
  if (useModuleState && registryLoaderOverride === undefined && isVitestWorker()) {
    return null
  }
  const snapshot = readWindowsEnvironmentRegistryHives({
    forceRefresh: options?.forceRefresh,
    now: options?.now,
    loader: options?.loader
  })
  if (!snapshot) {
    return null
  }
  const hklm = parseHiveEntries(snapshot.hklm, snapshot.volatileKeys)
  const hkcu = parseHiveEntries(snapshot.hkcu, HKCU_PROTECTED_KEYS)
  const merged = new Map(hklm)
  for (const [upper, entry] of hkcu) {
    merged.set(upper, entry)
  }
  return {
    hklmOk: snapshot.hklm.ok,
    hkcuOk: snapshot.hkcu.ok,
    volatileKeys: snapshot.volatileKeys,
    hives: { hklm, hkcu },
    merged,
    useModuleState
  }
}

function recordKnownPersistedKeys(merged: ReadonlyMap<string, WindowsRegistryEnvEntry>): void {
  // Retain every key ever seen so subsequent spawns copying frozen process.env still delete removed ones.
  const known = (moduleKnownPersistedKeys ??= new Set())
  for (const upper of merged.keys()) {
    known.add(upper)
  }
}

/** Captures startup registry keys and expanded values so later additions, changes, and deletions are detected. */
export function primeWindowsEnvironmentRegistryBaseline(options?: {
  platform?: NodeJS.Platform
  loader?: RegistryLoader
  env?: NodeJS.ProcessEnv
  forceRefresh?: boolean
  now?: number
}): void {
  if ((options?.platform ?? process.platform) !== 'win32') {
    return
  }
  if (options?.loader === undefined && moduleBaselineValues !== undefined) {
    return
  }
  const snapshot = readSnapshot(options)
  if (snapshot && snapshot.useModuleState && snapshot.hklmOk && snapshot.hkcuOk) {
    moduleBaselineValues = resolveMergedRegistryValues(snapshot.hives, options?.env ?? process.env)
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
  const snapshot = readSnapshot(options)
  if (!snapshot) {
    return
  }
  try {
    const { hklmOk, hkcuOk, volatileKeys, hives, merged, useModuleState } = snapshot
    if (useModuleState && hklmOk && hkcuOk) {
      if (moduleKnownPersistedKeys && moduleBaselineValues) {
        for (const key of Object.keys(env)) {
          const upper = key.toUpperCase()
          if (
            !merged.has(upper) &&
            !volatileKeys.has(upper) &&
            moduleKnownPersistedKeys.has(upper)
          ) {
            const baselineValue = moduleBaselineValues.get(upper)
            if (baselineValue === undefined || env[key] === baselineValue) {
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
      const keys = existingKeysByUpper.get(upper) ?? []
      keys.push(key)
      existingKeysByUpper.set(upper, keys)
    }

    const explicitKeysByUpper = new Map<string, string>()
    const effectiveOverrides = new Map<string, string>()
    const registryResolved = resolveMergedRegistryValues(hives, env)
    const keptInherited = new Set<string>()
    for (const [upper, entry] of merged) {
      const existingKeys = existingKeysByUpper.get(upper) ?? []
      // Keep inherited values while HKCU is unreadable, baseline is unprimed, or registry is unchanged.
      const currentValue = registryResolved.get(upper) ?? entry.value
      const keep =
        existingKeys.length > 0 &&
        (!hkcuOk ||
          !useModuleState ||
          moduleBaselineValues === undefined ||
          (moduleBaselineValues.has(upper) && moduleBaselineValues.get(upper) === currentValue))
      if (keep) {
        keptInherited.add(upper)
        const inheritedValue = env[existingKeys[0]]
        if (typeof inheritedValue === 'string') {
          effectiveOverrides.set(upper, inheritedValue)
        }
      }
    }
    for (const [key, value] of Object.entries(options?.explicitEnv ?? {})) {
      const upper = key.toUpperCase()
      if (value !== undefined && !explicitKeysByUpper.has(upper)) {
        explicitKeysByUpper.set(upper, key)
        effectiveOverrides.set(upper, value)
      }
    }

    const finalResolved =
      effectiveOverrides.size > 0
        ? resolveMergedRegistryValues(hives, env, effectiveOverrides)
        : registryResolved
    for (const [upper, entry] of merged) {
      const existingKeys = existingKeysByUpper.get(upper) ?? []
      const targetKey = explicitKeysByUpper.get(upper) ?? existingKeys[0] ?? entry.name
      if (keptInherited.has(upper)) {
        // Rename preserved inherited keys to the explicit spelling so exact-key envToDelete removes them.
        if (!existingKeys.includes(targetKey)) {
          const inheritedValue = env[existingKeys[0]]
          for (const key of existingKeys) {
            delete env[key]
          }
          if (typeof inheritedValue === 'string') {
            env[targetKey] = inheritedValue
          }
        }
        continue
      }
      for (const key of existingKeys) {
        delete env[key]
      }
      env[targetKey] = finalResolved.get(upper) ?? entry.value
    }

    if (useModuleState && hklmOk && hkcuOk && moduleBaselineValues === undefined) {
      moduleBaselineValues = registryResolved
    }
  } catch {
    // Registry refresh is best-effort and must never abort PTY creation.
  }
}

/** Stamps only registry entries added or changed since startup so WM_SETTINGCHANGE reaches daemon panes immediately. */
export function applyWindowsRegistryEnvironmentDelta(
  targetEnv: Record<string, string>,
  inheritedBaseEnv: NodeJS.ProcessEnv = process.env,
  options?: WindowsRegistryEnvironmentOptions
): void {
  if ((options?.platform ?? process.platform) !== 'win32') {
    return
  }
  const snapshot = readSnapshot(options)
  if (!snapshot) {
    return
  }
  try {
    const { hklmOk, hkcuOk, hives, merged, useModuleState } = snapshot
    if (!useModuleState || !hklmOk || !hkcuOk) {
      return
    }
    const registryResolved = resolveMergedRegistryValues(hives, inheritedBaseEnv)
    if (moduleBaselineValues === undefined) {
      moduleBaselineValues = registryResolved
      recordKnownPersistedKeys(merged)
      return
    }
    const inheritedByUpper = new Map<string, string>()
    for (const [key, value] of Object.entries(inheritedBaseEnv)) {
      const upper = key.toUpperCase()
      if (value !== undefined && !inheritedByUpper.has(upper)) {
        inheritedByUpper.set(upper, value)
      }
    }
    const effectiveOverrides = new Map<string, string>()
    for (const [upper, entry] of merged) {
      const inheritedValue = inheritedByUpper.get(upper)
      const currentValue = registryResolved.get(upper) ?? entry.value
      if (
        inheritedValue !== undefined &&
        moduleBaselineValues.has(upper) &&
        moduleBaselineValues.get(upper) === currentValue
      ) {
        effectiveOverrides.set(upper, inheritedValue)
      }
    }
    for (const [key, value] of Object.entries(targetEnv)) {
      effectiveOverrides.set(key.toUpperCase(), value)
    }
    const finalResolved =
      effectiveOverrides.size > 0
        ? resolveMergedRegistryValues(hives, inheritedBaseEnv, effectiveOverrides)
        : registryResolved
    const existingUppers = new Set(Object.keys(targetEnv).map((key) => key.toUpperCase()))
    for (const [upper, entry] of merged) {
      if (existingUppers.has(upper) || INDEXED_GIT_CONFIG_ENV_KEY_RE.test(upper)) {
        continue
      }
      const currentValue = registryResolved.get(upper) ?? entry.value
      if (!moduleBaselineValues.has(upper) || moduleBaselineValues.get(upper) !== currentValue) {
        targetEnv[entry.name] = finalResolved.get(upper) ?? entry.value
      }
    }
  } catch {
    // Best-effort delta stamping must never abort PTY creation.
  }
}

export function __setWindowsEnvironmentRegistryLoaderForTests(
  loader: RegistryLoader | null | undefined
): void {
  registryLoaderOverride = loader
  moduleKnownPersistedKeys = undefined
  moduleBaselineValues = undefined
  __setWindowsRegistryReaderLoaderForTests(loader)
}
