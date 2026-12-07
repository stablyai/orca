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
 * Records descendants of still-live members and job-confirmed processes (plus their live subtrees)
 * in `members` (safe to terminate), and other descendants of exited tree processes in `observed`
 * (verified for exit, never signalled).
 */
export function expandWindowsProcessTreeMembers(
  snapshot: WindowsProcessTreeSnapshot,
  rows: readonly WindowsProcessIdentityRow[],
  isProcessInJob?: (pid: number, born: number) => boolean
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
      if (
        parentBorn === undefined ||
        childBorn < parentBorn ||
        (parentPid === parent.pid &&
          holderBorn !== undefined &&
          holderBorn !== parent.born &&
          childBorn >= holderBorn)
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
      if (!observedKeys.has(key)) {
        observedKeys.add(key)
        addedObserved.push({ pid, born: childBorn })
      }
      return true
    })
  }
  for (const member of [snapshot.root, ...snapshot.members]) {
    if (listed.get(member.pid) === member.born) {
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
    if (!memberKeys.has(key) || listed.get(parent.pid) !== parent.born) {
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
