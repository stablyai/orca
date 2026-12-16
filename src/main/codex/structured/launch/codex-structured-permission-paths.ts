import path from 'node:path'
import {
  createNullRecord,
  isRecord,
  mergeCodexWorkspaceRoots,
  mergeFsLayer,
  setOwnProperty,
  validateCodexProfileChain
} from './codex-structured-permission-profile'

const GLOB_META = /[*?[\]{}]/

function globAnchorDir(pattern: string, anchor: string): string {
  const root = path.parse(pattern).root
  const body = root ? pattern.slice(root.length) : pattern
  const literal: string[] = []
  for (const part of body.split(/[/\\]/)) {
    if (GLOB_META.test(part)) {
      break
    }
    literal.push(part)
  }
  const prefix = literal.join('/')
  return root ? path.resolve(root, prefix) : path.resolve(anchor, prefix === '' ? '.' : prefix)
}

function resolveFsPattern(
  key: string,
  anchor: string
): { kind: 'path'; target: string } | { kind: 'glob'; anchor: string } {
  if (key === '.' || key === '**') {
    return { kind: 'path', target: path.resolve(anchor) }
  }
  const subtree = key.endsWith('/**') || key.endsWith('\\**') ? key.slice(0, -3) : null
  if (subtree !== null && !GLOB_META.test(subtree)) {
    return { kind: 'path', target: path.resolve(anchor, subtree || path.parse(anchor).root) }
  }
  if (GLOB_META.test(key)) {
    return { kind: 'glob', anchor: globAnchorDir(key, anchor) }
  }
  return { kind: 'path', target: path.resolve(anchor, key) }
}

function collectFlatFsRules(
  node: Record<string, unknown>,
  baseDir: string | null,
  cwd: string,
  workspaceRoots: readonly string[],
  out: { target: string; access: string }[],
  restrictGlobs: string[]
): void {
  const resolvedCwd = path.resolve(cwd)
  for (const [key, value] of Object.entries(node)) {
    if (baseDir === null && key === 'glob_scan_max_depth') {
      continue
    }
    const entries: ({ kind: 'path'; target: string } | { kind: 'glob'; anchor: string })[] =
      baseDir !== null
        ? [resolveFsPattern(key, baseDir)]
        : key === ':workspace_roots'
          ? workspaceRoots.map((target) => ({ kind: 'path' as const, target }))
          : key === ':root'
            ? [{ kind: 'path', target: path.parse(resolvedCwd).root }]
            : key.startsWith(':')
              ? []
              : [resolveFsPattern(key, resolvedCwd)]
    for (const entry of entries) {
      if (entry.kind === 'glob') {
        if ((typeof value === 'string' && value !== 'write') || isRecord(value)) {
          restrictGlobs.push(entry.anchor)
        }
      } else if (typeof value === 'string') {
        out.push({ target: path.resolve(entry.target), access: value })
      } else if (isRecord(value)) {
        collectFlatFsRules(value, entry.target, cwd, workspaceRoots, out, restrictGlobs)
      }
    }
  }
}

function pathCovers(ancestor: string, target: string): boolean {
  if (ancestor === target) {
    return true
  }
  const rel = path.relative(ancestor, target)
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith('../') &&
    !path.isAbsolute(rel)
  )
}

/** Fail-closed check: true only when the profile explicitly permits writing `targetPath` without a narrower override. */
export function isPathWritableByCodexPermissionProfile(
  configRead: unknown,
  profileId: string,
  targetPath: string,
  cwd: string
): boolean {
  const config = isRecord(configRead) ? configRead.config : undefined
  const permissions = isRecord(config) && isRecord(config.permissions) ? config.permissions : null
  if (!permissions) {
    return false
  }
  const validated = validateCodexProfileChain(permissions, profileId)
  if ('reason' in validated) {
    return false
  }
  const mergedFs = createNullRecord()
  if (validated.base === ':workspace') {
    setOwnProperty(mergedFs, ':workspace_roots', 'write')
  }
  const mergedRoots = mergeCodexWorkspaceRoots(validated.entries, (root) => path.resolve(cwd, root))
  const activeRoots = new Set<string>([path.resolve(cwd)])
  for (const [root, enabled] of Object.entries(mergedRoots)) {
    if (enabled) {
      activeRoots.add(root)
    } else {
      activeRoots.delete(root)
    }
  }
  const workspaceRoots = [...activeRoots]
  for (const entry of validated.entries) {
    if (Object.hasOwn(entry, 'filesystem') && isRecord(entry.filesystem)) {
      mergeFsLayer(mergedFs, entry.filesystem, false, true)
    }
  }
  const rules: { target: string; access: string }[] = []
  const restrictGlobs: string[] = []
  collectFlatFsRules(mergedFs, null, cwd, workspaceRoots, rules, restrictGlobs)
  const resolvedTarget = path.resolve(cwd, targetPath)
  if (
    restrictGlobs.some(
      (anchor) => pathCovers(anchor, resolvedTarget) || pathCovers(resolvedTarget, anchor)
    )
  ) {
    return false
  }
  let bestLen = -1
  let winningWrite = false
  for (const rule of rules) {
    if (!pathCovers(rule.target, resolvedTarget)) {
      continue
    }
    const len = rule.target.length
    if (len > bestLen) {
      bestLen = len
      winningWrite = rule.access === 'write'
    } else if (len === bestLen && rule.access !== 'write') {
      winningWrite = false
    }
  }
  return winningWrite
}
