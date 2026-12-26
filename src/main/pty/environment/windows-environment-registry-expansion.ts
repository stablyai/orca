import { expandWindowsEnvironmentVariablesWithLookup } from '../../../shared/shell/launch/windows-environment-expansion'

export type WindowsRegistryEnvEntry = {
  name: string
  upper: string
  value: string
  expand: boolean
}

export type WindowsRegistryHiveEntries = {
  hklm: ReadonlyMap<string, WindowsRegistryEnvEntry>
  hkcu: ReadonlyMap<string, WindowsRegistryEnvEntry>
}

export function resolveMergedRegistryValues(
  hives: WindowsRegistryHiveEntries,
  baseEnv: NodeJS.ProcessEnv,
  effectiveOverrides?: ReadonlyMap<string, string>
): Map<string, string> {
  const inheritedLookup = new Map<string, string>()
  for (const key of Object.keys(baseEnv)) {
    const upper = key.toUpperCase()
    const value = baseEnv[key]
    if (typeof value === 'string' && !inheritedLookup.has(upper)) {
      inheritedLookup.set(upper, value)
    }
  }

  const hklmCache = new Map<string, string>()
  const visitingHklm = new Set<string>()
  const resolveHklm = (
    upper: string,
    isTarget: boolean
  ): { value: string | undefined; cyclic: boolean } => {
    if (!isTarget && effectiveOverrides?.has(upper)) {
      return { value: effectiveOverrides.get(upper), cyclic: false }
    }
    const entry = hives.hklm.get(upper)
    if (!entry) {
      return { value: inheritedLookup.get(upper), cyclic: false }
    }
    if (!entry.expand) {
      return { value: entry.value, cyclic: false }
    }
    const cached = hklmCache.get(upper)
    if (cached !== undefined) {
      return { value: cached, cyclic: false }
    }
    if (visitingHklm.has(upper)) {
      return { value: undefined, cyclic: true }
    }
    visitingHklm.add(upper)
    let cyclic = false
    const expanded = expandWindowsEnvironmentVariablesWithLookup(entry.value, (ref) => {
      const resolved = resolveHklm(ref.toUpperCase(), false)
      if (resolved.cyclic) {
        cyclic = true
      }
      return resolved.value
    })
    visitingHklm.delete(upper)
    if (!cyclic) {
      hklmCache.set(upper, expanded)
    }
    return { value: expanded, cyclic }
  }

  const resolvedHklm = new Map<string, string>()
  for (const [upper, entry] of hives.hklm) {
    resolvedHklm.set(upper, resolveHklm(upper, true).value ?? entry.value)
  }

  const hkcuCache = new Map<string, string>()
  const visitingHkcu = new Set<string>()
  const resolveHkcu = (
    upper: string,
    isTarget: boolean
  ): { value: string | undefined; cyclic: boolean } => {
    if (!isTarget && effectiveOverrides?.has(upper)) {
      return { value: effectiveOverrides.get(upper), cyclic: false }
    }
    const entry = hives.hkcu.get(upper)
    if (!entry) {
      return {
        value: resolvedHklm.get(upper) ?? inheritedLookup.get(upper),
        cyclic: false
      }
    }
    if (!entry.expand) {
      return { value: entry.value, cyclic: false }
    }
    const cached = hkcuCache.get(upper)
    if (cached !== undefined) {
      return { value: cached, cyclic: false }
    }
    if (visitingHkcu.has(upper)) {
      return { value: undefined, cyclic: true }
    }
    visitingHkcu.add(upper)
    let cyclic = false
    const expanded = expandWindowsEnvironmentVariablesWithLookup(entry.value, (ref) => {
      const refUpper = ref.toUpperCase()
      // HKCU self-references (e.g. JAVA_OPTS=%JAVA_OPTS% -Dfoo) inherit the machine value.
      if (refUpper === upper) {
        return resolvedHklm.get(refUpper)
      }
      const resolved = resolveHkcu(refUpper, false)
      if (resolved.cyclic) {
        cyclic = true
      }
      return resolved.value
    })
    visitingHkcu.delete(upper)
    if (!cyclic) {
      hkcuCache.set(upper, expanded)
    }
    return { value: expanded, cyclic }
  }

  const resolvedValues = new Map(resolvedHklm)
  for (const [upper, entry] of hives.hkcu) {
    resolvedValues.set(upper, resolveHkcu(upper, true).value ?? entry.value)
  }
  return resolvedValues
}
