import {
  clampTaskNameSegment,
  finishWorktreeNameSegment,
  sanitizeWorktreeBranchSegments
} from '../../../workspaces/paths/worktree-name-sanitization'

function sanitizeSegment(name: string, fallback: string): string {
  const flat = name.trim().replaceAll(/[\\/]+/g, '-')
  // ASCII names keep the folder they always had: the shared rule would turn `my--repo` into `my-repo`.
  const cleaned = /\P{ASCII}/u.test(flat)
    ? finishWorktreeNameSegment(
        clampTaskNameSegment(sanitizeWorktreeBranchSegments(flat, process.platform)),
        process.platform
      )
    : flat
        .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^\.+/, '')
        .replace(/^-+|-+$/g, '')
  return !cleaned || cleaned === '.git' ? fallback : cleaned
}

/** Two names with one key share a folder on disks that ignore letter case or Unicode form. */
export function memberPathKey(memberPath: string): string {
  // Lower then upper case, on decomposed text, folds what macOS does: `straße` is `STRASSE` there.
  return memberPath.normalize('NFD').toLowerCase().toUpperCase()
}

/** Names each member's folder in the workspace after the member, unique within `members`. */
export function assignUniqueSegments<T extends { displayName: string }>(
  members: readonly T[]
): (T & { segment: string })[] {
  const used = new Set<string>()
  return members.map((member, index) => {
    const base = sanitizeSegment(member.displayName, `member-${index + 1}`)
    let candidate = base
    let suffix = 2
    while (used.has(memberPathKey(candidate))) {
      const withSuffix = `${base}-${suffix}`
      // Why: a legal ASCII basename can already fill the filesystem's 255-byte segment limit.
      candidate =
        Buffer.byteLength(withSuffix) <= 255
          ? withSuffix
          : `${clampTaskNameSegment(base)}-${suffix}`
      suffix += 1
    }
    used.add(memberPathKey(candidate))
    return { ...member, segment: candidate }
  })
}
