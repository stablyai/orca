import { escapeWindowsDeviceName } from '../../../../shared/browser/downloads/browser-download-filename'
import {
  clampTaskNameSegment,
  sanitizeNameSegment
} from '../../../ipc/worktrees/paths/worktree-name-sanitization'

function sanitizeSegment(name: string, fallback: string): string {
  const flat = name.trim().replaceAll(/[\\/]+/g, '-')
  // Preserve ASCII names like my--repo and v1..2 while keeping every member a single safe segment.
  const cleaned = /\P{ASCII}/u.test(flat)
    ? sanitizeNameSegment(flat)
    : flat.replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
  const segment = clampTaskNameSegment(cleaned.replace(/^[.-]+/, '')).replace(/(?<![.-])[.-]+$/, '')
  return escapeWindowsDeviceName(segment || fallback, process.platform)
}

/** Two names with one key share a folder on disks that ignore letter case or Unicode form. */
export function memberPathKey(memberPath: string): string {
  return memberPath.normalize('NFC').toLowerCase()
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
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(memberPathKey(candidate))
    return { ...member, segment: candidate }
  })
}
