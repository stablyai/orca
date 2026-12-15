export type CodexInstalledDerivedAsk = {
  id: string
  configKey: string
  signature: string
}

export type CodexAskProfilePolicy =
  | {
      kind: 'derived'
      profileId: string
      configKey: string
      configValue: Record<string, unknown>
      signature: string
    }
  | { kind: 'unusable'; profileId: string; reason: string }

export type CodexPermissionProfileAnalysis = {
  id: string
  kind: 'read-only' | 'workspace-write' | 'unclassified'
  askPolicy: CodexAskProfilePolicy
}

const ALLOWED_PROFILE_KEYS = new Set([
  'description',
  'extends',
  'workspace_roots',
  'filesystem',
  'network',
  'credentials'
])
const KNOWN_FS_VALUES = new Set(['read', 'write', 'deny', 'none'])
const DERIVED_ASK_BASE_ID = '__orca_ask_readonly'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
export function createNullRecord<T = unknown>(): Record<string, T> {
  const out: Record<string, T> = {}
  Object.setPrototypeOf(out, null)
  return out
}
export function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}
function ownProperty(target: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(target, key) ? target[key] : undefined
}
function cloneNullRecord(source: Record<string, unknown>): Record<string, unknown> {
  return Object.assign(createNullRecord(), source)
}

function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNulls)
  }
  if (!isRecord(value)) {
    return value
  }
  const out = createNullRecord()
  for (const [key, entry] of Object.entries(value)) {
    if (entry != null) {
      setOwnProperty(out, key, stripNulls(entry))
    }
  }
  return out
}

export function mergeCodexWorkspaceRoots(
  entries: readonly Record<string, unknown>[],
  resolveKey?: (root: string) => string
): Record<string, boolean> {
  const merged = createNullRecord<boolean>()
  for (const entry of entries) {
    const roots = ownProperty(entry, 'workspace_roots')
    if (isRecord(roots)) {
      for (const [rawRoot, enabled] of Object.entries(roots)) {
        if (typeof enabled === 'boolean') {
          setOwnProperty(merged, resolveKey ? resolveKey(rawRoot) : rawRoot, enabled)
        }
      }
    }
  }
  return merged
}

function validateFsNode(node: Record<string, unknown>, topLevel: boolean): boolean {
  return Object.entries(node).every(([key, value]) =>
    topLevel && key === 'glob_scan_max_depth'
      ? value === null || value === undefined || typeof value === 'number'
      : typeof value === 'string'
        ? KNOWN_FS_VALUES.has(value)
        : isRecord(value) && validateFsNode(value, false)
  )
}

export function mergeFsLayer(
  target: Record<string, unknown>,
  layer: Record<string, unknown>,
  downgradeWrite: boolean,
  topLevel: boolean
): void {
  for (const [key, value] of Object.entries(layer)) {
    if (topLevel && key === 'glob_scan_max_depth') {
      if (typeof value === 'number') {
        setOwnProperty(target, key, value)
      }
    } else if (typeof value === 'string') {
      setOwnProperty(target, key, downgradeWrite && value === 'write' ? 'read' : value)
    } else if (isRecord(value)) {
      const prev = ownProperty(target, key)
      const next = isRecord(prev) ? cloneNullRecord(prev) : createNullRecord()
      mergeFsLayer(next, value, downgradeWrite, false)
      setOwnProperty(target, key, next)
    }
  }
}

function mergeNetwork(
  target: Record<string, unknown>,
  layer: Record<string, unknown>,
  topLevel = true
): Record<string, unknown> {
  const out = cloneNullRecord(target)
  for (const [key, value] of Object.entries(layer)) {
    if (value == null) {
      continue
    }
    const prev = ownProperty(out, key)
    if (topLevel && key === 'domains' && isRecord(value)) {
      const domains = createNullRecord()
      for (const [host, rule] of [
        ...(isRecord(prev) ? Object.entries(prev) : []),
        ...Object.entries(value)
      ]) {
        if (rule != null) {
          setOwnProperty(domains, host.toLowerCase(), stripNulls(rule))
        }
      }
      setOwnProperty(out, key, domains)
    } else {
      setOwnProperty(
        out,
        key,
        isRecord(prev) && isRecord(value) ? mergeNetwork(prev, value, false) : stripNulls(value)
      )
    }
  }
  return out
}

function fsHasWrite(node: Record<string, unknown>, topLevel: boolean): boolean {
  return Object.entries(node).some(
    ([key, value]) =>
      !(topLevel && key === 'glob_scan_max_depth') &&
      (value === 'write' || (isRecord(value) && fsHasWrite(value, false)))
  )
}

function fsGrantsRootWrite(node: Record<string, unknown>): boolean {
  return Object.entries(node).some(
    ([key, value]) =>
      (key === ':root' || key === '/' || key === '\\' || /^[A-Za-z]:[/\\]?$/.test(key)) &&
      (value === 'write' || (isRecord(value) && ownProperty(value, '.') === 'write'))
  )
}

function profileEntryFailure(current: string, entry: Record<string, unknown>): string | null {
  const unknownKey = Object.keys(entry).find((key) => !ALLOWED_PROFILE_KEYS.has(key))
  const roots = ownProperty(entry, 'workspace_roots')
  const network = ownProperty(entry, 'network')
  const fs = ownProperty(entry, 'filesystem')
  const invalidRoots =
    roots != null &&
    (!isRecord(roots) || !Object.values(roots).every((v) => typeof v === 'boolean'))
  return unknownKey
    ? `profile "${current}" uses unrecognized field "${unknownKey}"`
    : ownProperty(entry, 'credentials') != null
      ? `profile "${current}" configures credentials`
      : invalidRoots
        ? `profile "${current}" has invalid workspace_roots`
        : network != null && !isRecord(network)
          ? `profile "${current}" has invalid network configuration`
          : fs != null && (!isRecord(fs) || !validateFsNode(fs, true))
            ? `profile "${current}" has unsupported filesystem rules`
            : null
}

export function validateCodexProfileChain(
  permissions: Record<string, unknown>,
  id: string
):
  | { base: null | ':read-only' | ':workspace'; entries: Record<string, unknown>[] }
  | { reason: string } {
  const seen = new Set<string>()
  const reversed: Record<string, unknown>[] = []
  let current = id
  let base: null | ':read-only' | ':workspace' = null
  for (;;) {
    if (seen.has(current)) {
      return { reason: `cyclic extends chain at "${current}"` }
    }
    seen.add(current)
    if (!Object.hasOwn(permissions, current)) {
      return { reason: `profile definition for "${current}" is not available` }
    }
    const entry = permissions[current]
    if (!isRecord(entry)) {
      return { reason: `profile "${current}" has an unreadable definition` }
    }
    const failure = profileEntryFailure(current, entry)
    if (failure) {
      return { reason: failure }
    }
    reversed.push(entry)
    const parent = ownProperty(entry, 'extends')
    if (parent == null) {
      break
    }
    if (parent === ':read-only' || parent === ':workspace') {
      base = parent
      break
    }
    if (!isNonBlankString(parent) || parent.startsWith(':')) {
      return { reason: `profile "${current}" extends unsupported parent "${String(parent)}"` }
    }
    current = parent
  }
  return { base, entries: reversed.toReversed() }
}

function chooseDerivedAskId(permissions: Record<string, unknown>): string {
  let candidate = DERIVED_ASK_BASE_ID
  for (let suffix = 1; Object.hasOwn(permissions, candidate); suffix += 1) {
    candidate = `${DERIVED_ASK_BASE_ID}_${suffix}`
  }
  return candidate
}

function unusableProfile(id: string, reason: string): CodexPermissionProfileAnalysis {
  return { id, kind: 'unclassified', askPolicy: { kind: 'unusable', profileId: id, reason } }
}

/** Exact raw `default_permissions` analysis (never trims profile names); built-in `:` profiles stay legacy. */
export function analyzeCodexDefaultPermissionProfile(
  configRead: unknown
): CodexPermissionProfileAnalysis | null {
  const config = isRecord(configRead) ? ownProperty(configRead, 'config') : undefined
  const id = isRecord(config) ? ownProperty(config, 'default_permissions') : undefined
  if (!isRecord(config) || !isNonBlankString(id) || id.startsWith(':')) {
    return null
  }
  const rawPermissions = ownProperty(config, 'permissions')
  if (!isRecord(rawPermissions)) {
    return unusableProfile(id, 'config/read omitted permissions table')
  }
  const validated = validateCodexProfileChain(rawPermissions, id)
  if ('reason' in validated) {
    return unusableProfile(id, validated.reason)
  }
  const mergedFs = createNullRecord()
  const derivedFs = createNullRecord()
  let mergedNetwork = createNullRecord()
  for (const entry of validated.entries) {
    const filesystem = ownProperty(entry, 'filesystem')
    if (isRecord(filesystem)) {
      mergeFsLayer(mergedFs, filesystem, false, true)
      mergeFsLayer(derivedFs, filesystem, true, true)
    }
    const network = ownProperty(entry, 'network')
    if (isRecord(network)) {
      mergedNetwork = mergeNetwork(mergedNetwork, network)
    }
  }
  const mergedWorkspaceRoots = mergeCodexWorkspaceRoots(validated.entries)
  const kind =
    validated.base !== ':workspace' && !fsHasWrite(mergedFs, true)
      ? 'read-only'
      : fsGrantsRootWrite(mergedFs)
        ? 'unclassified'
        : 'workspace-write'
  const profileId = chooseDerivedAskId(rawPermissions)
  const configValue = createNullRecord()
  if (validated.base) {
    setOwnProperty(configValue, 'extends', ':read-only')
  }
  const sections: readonly [string, Record<string, unknown>][] = [
    ['workspace_roots', mergedWorkspaceRoots],
    ['filesystem', derivedFs],
    ['network', mergedNetwork]
  ]
  for (const [key, value] of sections) {
    if (Object.keys(value).length > 0) {
      setOwnProperty(configValue, key, value)
    }
  }
  return {
    id,
    kind,
    askPolicy: {
      kind: 'derived',
      profileId,
      configKey: `permissions.${profileId}`,
      configValue,
      signature: JSON.stringify({ id, profileId, base: validated.base, configValue, mergedFs })
    }
  }
}
