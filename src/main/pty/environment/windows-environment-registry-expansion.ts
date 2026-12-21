import { expandWindowsEnvironmentVariablesWithLookup } from '../../../shared/shell/launch/windows-environment-expansion'

export type WindowsRegistryEnvEntry = {
  name: string
  upper: string
  value: string
  expand: boolean
}

export function resolveMergedRegistryValues(
  merged: ReadonlyMap<string, WindowsRegistryEnvEntry>,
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

  const expandedCache = new Map<string, string>()
  const visiting = new Set<string>()
  const resolveValue = (
    upper: string,
    isTarget: boolean
  ): { value: string | undefined; cyclic: boolean } => {
    // References inside REG_EXPAND_SZ expand against the effective value the PTY receives.
    if (!isTarget && effectiveOverrides?.has(upper)) {
      return { value: effectiveOverrides.get(upper), cyclic: false }
    }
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
      const resolved = resolveValue(ref.toUpperCase(), false)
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
    resolvedValues.set(upper, resolveValue(upper, true).value ?? entry.value)
  }
  return resolvedValues
}
