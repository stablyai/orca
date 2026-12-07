import {
  childrenByParent,
  descendants
} from '../../shared/process-observation/tables/process-tree-walk'
import type { WindowsProcessIdentityRow } from './windows-process-table'
import type {
  WindowsProcessIdentity,
  WindowsProcessTreeSnapshot
} from './windows-process-tree-identity'

/**
 * The root's descendants by parent pid. Windows keeps a dead parent's pid on its children, so a
 * child born before its listed parent belongs to an earlier holder of that pid. Null when the
 * root's pid now names another process. When `rootHandleReleasedAtMs` is set, direct root children
 * must have a known creation time strictly before that handle-release bound. A child whose
 * creation time is unknown is left out, or when `strict` (it may be the root's) makes the whole
 * result null.
 */
export function windowsProcessDescendants(
  rows: readonly WindowsProcessIdentityRow[],
  root: WindowsProcessIdentity,
  strict: boolean,
  rootHandleReleasedAtMs?: number
): WindowsProcessIdentity[] | null {
  const born = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  if (born.has(root.pid) && born.get(root.pid) !== root.born) {
    return null
  }
  const found: WindowsProcessIdentity[] = []
  let unknownChild = false
  const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
  descendants(children, root.pid, (pid, parent) => {
    const childBorn = born.get(pid)
    const parentBorn = parent === root.pid ? root.born : born.get(parent)
    unknownChild ||= childBorn === undefined
    if (
      childBorn === undefined ||
      parentBorn === undefined ||
      childBorn < parentBorn ||
      (parent === root.pid &&
        rootHandleReleasedAtMs !== undefined &&
        childBorn >= rootHandleReleasedAtMs)
    ) {
      return false
    }
    found.push({ pid, born: childBorn })
    return true
  })
  return strict && unknownChild ? null : found
}

/**
 * Records descendants of still-live members and job-confirmed processes (plus their live subtrees)
 * in `members` (safe to terminate), and other descendants of exited tree processes in `observed`
 * (verified for exit, never signalled).
 */
export function expandWindowsProcessTreeMembers(
  snapshot: WindowsProcessTreeSnapshot,
  rows: readonly WindowsProcessIdentityRow[],
  isProcessInJob?: (pid: number, born: number) => boolean,
  rootHandleReleasedAtMs?: number
): { snapshot: WindowsProcessTreeSnapshot; incomplete: boolean } {
  const listed = new Map(rows.map((row) => [row.pid, row.creationTimeMs] as const))
  const children = childrenByParent(rows.map((row) => [row.pid, row.ppid] as const))
  const observedList = snapshot.observed ?? []
  const memberKeys = new Set([snapshot.root, ...snapshot.members].map((m) => `${m.pid}:${m.born}`))
  const observedKeys = new Set(observedList.map((m) => `${m.pid}:${m.born}`))
  const addedMembers: WindowsProcessIdentity[] = []
  const addedObserved: WindowsProcessIdentity[] = []
  const promotedLive: WindowsProcessIdentity[] = []
  let incomplete = false
  const walkConfirmed = (parent: WindowsProcessIdentity) => {
    descendants(children, parent.pid, (pid, parentPid) => {
      const childBorn = listed.get(pid)
      const parentBorn = parentPid === parent.pid ? parent.born : listed.get(parentPid)
      if (childBorn === undefined) {
        incomplete = true
        return false
      }
      if (parentBorn === undefined || childBorn < parentBorn) {
        return false
      }
      const key = `${pid}:${childBorn}`
      if (!memberKeys.has(key)) {
        memberKeys.add(key)
        addedMembers.push({ pid, born: childBorn })
      }
      return true
    })
  }
  const walkExited = (parent: WindowsProcessIdentity) => {
    const holderBorn = listed.get(parent.pid)
    descendants(children, parent.pid, (pid, parentPid) => {
      const childBorn = listed.get(pid)
      const parentBorn = parentPid === parent.pid ? parent.born : listed.get(parentPid)
      if (childBorn === undefined) {
        incomplete = true
        return false
      }
      const atRootReleaseBound =
        parent === snapshot.root &&
        parentPid === snapshot.root.pid &&
        rootHandleReleasedAtMs !== undefined &&
        childBorn === rootHandleReleasedAtMs
      if (
        parentBorn === undefined ||
        childBorn < parentBorn ||
        (parentPid === parent.pid &&
          holderBorn !== undefined &&
          holderBorn !== parent.born &&
          childBorn >= holderBorn) ||
        (parent === snapshot.root &&
          parentPid === snapshot.root.pid &&
          rootHandleReleasedAtMs !== undefined &&
          childBorn > rootHandleReleasedAtMs)
      ) {
        return false
      }
      const key = `${pid}:${childBorn}`
      if (memberKeys.has(key)) {
        return false
      }
      if (isProcessInJob?.(pid, childBorn) === true) {
        const promoted = { pid, born: childBorn }
        memberKeys.add(key)
        addedMembers.push(promoted)
        promotedLive.push(promoted)
        return false
      }
      if (atRootReleaseBound) {
        return false
      }
      if (!observedKeys.has(key)) {
        observedKeys.add(key)
        addedObserved.push({ pid, born: childBorn })
      }
      return true
    })
  }
  const rootReleased = rootHandleReleasedAtMs !== undefined
  for (const member of [snapshot.root, ...snapshot.members]) {
    if (!(member === snapshot.root && rootReleased) && listed.get(member.pid) === member.born) {
      walkConfirmed(member)
    }
  }
  for (const entry of observedList) {
    const key = `${entry.pid}:${entry.born}`
    if (
      !memberKeys.has(key) &&
      listed.get(entry.pid) === entry.born &&
      isProcessInJob?.(entry.pid, entry.born) === true
    ) {
      memberKeys.add(key)
      addedMembers.push(entry)
      promotedLive.push(entry)
    }
  }
  for (const parent of [snapshot.root, ...snapshot.members, ...observedList]) {
    const key = `${parent.pid}:${parent.born}`
    if (
      !memberKeys.has(key) ||
      (parent === snapshot.root && rootReleased) ||
      listed.get(parent.pid) !== parent.born
    ) {
      walkExited(parent)
    }
  }
  for (const promoted of promotedLive) {
    walkConfirmed(promoted)
  }
  if (addedMembers.length === 0 && addedObserved.length === 0) {
    return { snapshot, incomplete }
  }
  const members =
    addedMembers.length > 0 ? [...snapshot.members, ...addedMembers] : snapshot.members
  const observed = [...observedList, ...addedObserved].filter(
    (entry) => !memberKeys.has(`${entry.pid}:${entry.born}`)
  )
  return {
    snapshot: { root: snapshot.root, members, ...(observed.length > 0 ? { observed } : {}) },
    incomplete
  }
}
