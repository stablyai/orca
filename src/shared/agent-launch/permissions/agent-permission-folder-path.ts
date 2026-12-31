const MAX_FOLDER_PATH_LENGTH = 4096
const WINDOWS_DRIVE_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/
const WINDOWS_UNC_ABSOLUTE_RE = /^\\\\[^\\/]+\\[^\\/]+/

function resolveSegments(
  rawSegments: readonly string[],
  rejectTraversal: boolean
): string[] | null {
  const stack: string[] = []
  for (const segment of rawSegments) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (rejectTraversal) {
        return null
      }
      if (stack.length > 0) {
        stack.pop()
      }
      continue
    }
    stack.push(segment)
  }
  return stack
}

type ParsedAbsolutePath =
  | { kind: 'posix'; normalized: string; segments: string[] }
  | { kind: 'windows-drive'; drive: string; normalized: string; segments: string[] }
  | { kind: 'windows-unc'; root: string; normalized: string; segments: string[] }

function parseAbsolutePath(
  rawPath: string,
  options: { rejectTraversal?: boolean } = {}
): ParsedAbsolutePath | null {
  if (typeof rawPath !== 'string') {
    return null
  }
  const trimmed = rawPath.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_FOLDER_PATH_LENGTH ||
    trimmed.includes('\0') ||
    trimmed.includes('\n') ||
    trimmed.includes('\r')
  ) {
    return null
  }
  const rejectTraversal = options.rejectTraversal === true
  if (WINDOWS_UNC_ABSOLUTE_RE.test(trimmed)) {
    const slashNormalized = trimmed.replace(/\//g, '\\')
    const rawParts = slashNormalized.slice(2).split('\\')
    const server = rawParts[0]
    const share = rawParts[1]
    if (!server || !share) {
      return null
    }
    const tail = resolveSegments(rawParts.slice(2), rejectTraversal)
    if (tail === null) {
      return null
    }
    const root = `\\\\${server}\\${share}`
    return {
      kind: 'windows-unc',
      root,
      normalized: tail.length > 0 ? `${root}\\${tail.join('\\')}` : root,
      segments: tail
    }
  }
  if (WINDOWS_DRIVE_ABSOLUTE_RE.test(trimmed)) {
    const drive = trimmed[0]!.toUpperCase()
    const rest = trimmed.slice(2).replace(/\//g, '\\')
    const tail = resolveSegments(rest.split('\\'), rejectTraversal)
    if (tail === null) {
      return null
    }
    return {
      kind: 'windows-drive',
      drive,
      normalized: tail.length > 0 ? `${drive}:\\${tail.join('\\')}` : `${drive}:\\`,
      segments: tail
    }
  }
  if (trimmed.startsWith('/')) {
    const tail = resolveSegments(trimmed.split('/'), rejectTraversal)
    if (tail === null) {
      return null
    }
    return {
      kind: 'posix',
      normalized: tail.length > 0 ? `/${tail.join('/')}` : '/',
      segments: tail
    }
  }
  return null
}

/**
 * Normalizes an absolute POSIX or Windows folder path for host permission rules.
 * Returns null for relative, empty, malformed, or (when `rejectTraversal: true`) `..`-containing paths.
 */
export function normalizeAgentPermissionFolderPath(
  rawPath: string,
  options?: { rejectTraversal?: boolean }
): string | null {
  return parseAbsolutePath(rawPath, options)?.normalized ?? null
}

export function isValidAgentPermissionFolderPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    normalizeAgentPermissionFolderPath(value, { rejectTraversal: true }) !== null
  )
}

/**
 * Returns the matched rule's segment depth when `targetPath` is equal to or inside `rulePath`
 * along a strict path-segment boundary; otherwise returns null.
 * POSIX paths match case-sensitively; Windows drive/UNC paths match case-insensitively.
 */
export function folderPermissionRuleMatchDepth(
  rulePath: string,
  targetPath: string
): number | null {
  const rule = parseAbsolutePath(rulePath)
  const target = parseAbsolutePath(targetPath)
  if (!rule || !target || rule.kind !== target.kind) {
    return null
  }
  if (rule.segments.length > target.segments.length) {
    return null
  }
  if (rule.kind === 'windows-drive' && target.kind === 'windows-drive') {
    if (rule.drive !== target.drive) {
      return null
    }
    for (let i = 0; i < rule.segments.length; i += 1) {
      if (rule.segments[i]!.toLowerCase() !== target.segments[i]!.toLowerCase()) {
        return null
      }
    }
    return rule.segments.length
  }
  if (rule.kind === 'windows-unc' && target.kind === 'windows-unc') {
    if (rule.root.toLowerCase() !== target.root.toLowerCase()) {
      return null
    }
    for (let i = 0; i < rule.segments.length; i += 1) {
      if (rule.segments[i]!.toLowerCase() !== target.segments[i]!.toLowerCase()) {
        return null
      }
    }
    return rule.segments.length
  }
  if (rule.kind === 'posix' && target.kind === 'posix') {
    for (let i = 0; i < rule.segments.length; i += 1) {
      if (rule.segments[i] !== target.segments[i]) {
        return null
      }
    }
    return rule.segments.length
  }
  return null
}

export function isStrictAncestorPermissionFolder(
  rulePath: string,
  descendantPath: string
): boolean {
  const rule = parseAbsolutePath(rulePath)
  const descendant = parseAbsolutePath(descendantPath)
  if (!rule || !descendant) {
    return false
  }
  const depth = folderPermissionRuleMatchDepth(rule.normalized, descendant.normalized)
  return depth !== null && depth < descendant.segments.length
}
