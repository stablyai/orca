import { randomUUID } from 'node:crypto'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
export type CleanupTarget = {
  host: string
  id: string
  instance: string
  roots: readonly string[]
}

function rootKey(root: string): string {
  const path = canonicalWorktreePath(root)
  return process.platform === 'darwin' ? path.normalize('NFC').toLowerCase() : path
}

function overlaps(a: CleanupTarget, b: CleanupTarget): boolean {
  return (
    a.host === b.host &&
    (a.id === b.id ||
      a.roots.some((left) =>
        b.roots.some(
          (right) => isPathInsideOrEqual(left, right) || isPathInsideOrEqual(right, left)
        )
      ))
  )
}

type Entry = { target: CleanupTarget; exclusive: boolean; recheck?: () => Promise<void> }

export class CleanupGate {
  private readonly folderRegistrations = new Map<string, { path: string; instance: string }>()
  folderInstance(id: string, path: string): string {
    const current = this.folderRegistrations.get(id)
    if (current?.path === path) {
      return current.instance
    }
    const instance = randomUUID()
    this.folderRegistrations.set(id, { path, instance })
    return instance
  }

  retireFolder(id: string): void {
    this.folderRegistrations.delete(id)
  }

  private epoch = 0
  get generation(): number {
    return this.epoch
  }
  private readonly active = new Set<Entry>()
  private readonly observed = new Map<string, { target: CleanupTarget; revision: string }>()

  revision(target: CleanupTarget): string {
    const key = JSON.stringify([target.host, target.id])
    const current = this.observed.get(key)
    if (
      current &&
      current.target.instance === target.instance &&
      JSON.stringify(current.target.roots) === JSON.stringify(target.roots.map(rootKey))
    ) {
      return current.revision
    }
    const revision = randomUUID()
    this.observed.set(key, { target: { ...target, roots: target.roots.map(rootKey) }, revision })
    return revision
  }

  forget(target: CleanupTarget): void {
    const key = JSON.stringify([target.host, target.id])
    if (this.observed.get(key)?.target.instance === target.instance) {
      this.observed.delete(key)
    }
  }

  bindRecheck(target: CleanupTarget, recheck: () => Promise<void>): void {
    for (const entry of this.active) {
      if (
        entry.exclusive &&
        entry.target.id === target.id &&
        entry.target.host === target.host &&
        !entry.recheck
      ) {
        entry.recheck = recheck
        return
      }
    }
    throw new Error('removal_in_progress')
  }

  owns(target: CleanupTarget, recheck?: () => Promise<void>): boolean {
    if (!recheck) {
      return false
    }
    for (const e of this.active) {
      if (
        e.exclusive &&
        e.recheck === recheck &&
        e.target.id === target.id &&
        e.target.host === target.host &&
        e.target.instance === target.instance
      ) {
        return true
      }
    }
    return false
  }

  private writing?: Entry

  // Only the first matching synchronous store mutation may consume this permission.
  commit<T>(recheck: (() => Promise<void>) | undefined, write: () => T): T {
    if (!recheck) {
      return write()
    }
    const owner = [...this.active].find((entry) => entry.exclusive && entry.recheck === recheck)
    if (!owner) {
      return write()
    }
    const prior = this.writing
    this.writing = owner
    try {
      return write()
    } finally {
      this.writing = prior
    }
  }

  assertWritable(input: CleanupTarget): void {
    if (!this.active.size) {
      return
    }
    const target = { ...input, roots: input.roots.map(rootKey) }
    for (const entry of this.active) {
      if (!entry.exclusive || !overlaps(entry.target, target)) {
        continue
      }
      if (
        this.writing !== entry ||
        target.id !== entry.target.id ||
        target.host !== entry.target.host
      ) {
        throw new Error('removal_in_progress')
      }
      this.writing = undefined
    }
  }

  changed(input: CleanupTarget): void {
    this.advance({ ...input, roots: input.roots.map(rootKey) })
  }

  private advance(target: CleanupTarget): void {
    this.epoch++
    for (const item of this.observed.values()) {
      if (overlaps(target, item.target)) {
        item.revision = randomUUID()
      }
    }
  }

  private enter(input: CleanupTarget, exclusive: boolean): () => void {
    const target = { ...input, roots: input.roots.map(rootKey) }
    for (const entry of this.active) {
      if ((exclusive || entry.exclusive) && overlaps(entry.target, target)) {
        throw new Error(entry.exclusive ? 'removal_in_progress' : 'workspace_busy')
      }
    }
    const entry = { target, exclusive }
    this.active.add(entry)
    if (!exclusive) {
      this.advance(target)
    }
    return () => {
      if (this.active.delete(entry) && !exclusive) {
        this.advance(target)
      }
    }
  }

  admit(target: CleanupTarget): () => void {
    return this.enter(target, false)
  }

  reserve(target: CleanupTarget): () => void {
    return this.enter(target, true)
  }
}

export const cleanupGate = new CleanupGate()

export function cleanupTarget(
  id: string,
  host = 'local',
  instance = '',
  path?: string
): CleanupTarget {
  const root = path ?? splitWorktreeIdForFilesystem(id)?.worktreePath
  return { id, host, instance, roots: root ? [root] : [] }
}

export function admitSelector(selector: string | undefined): (() => void) | undefined {
  if (!selector) {
    return undefined
  }
  const id = selector.startsWith('id:') ? selector.slice(3) : selector
  if (!id.startsWith('folder:') && !splitWorktreeIdForFilesystem(id)) {
    return undefined
  }
  return cleanupGate.admit(cleanupTarget(id))
}
