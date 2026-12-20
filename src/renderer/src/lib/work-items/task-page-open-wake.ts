import type { TaskProvider } from '../../../../shared/work-items/task-providers'

// One slot: the latest user entry into Tasks. A launch restore or a source flap finds none.
let armed: TaskProvider | 'any' | null = null

/** The user opened Tasks or picked a source: that source's first list read may start a stopped WSL distro (E9). */
export function armTaskPageOpenWake(source: TaskProvider | 'any'): void {
  armed = source
}

/** One-shot: true for the first list pass of the source the user opened; another source keeps it. */
export function takeTaskPageOpenWake(source: TaskProvider): boolean {
  if (armed !== source && armed !== 'any') {
    return false
  }
  armed = null
  return true
}

export function disarmTaskPageOpenWake(): void {
  armed = null
}
