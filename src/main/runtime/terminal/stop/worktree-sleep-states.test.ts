import { expect, it } from 'vitest'
import { hostSleepKey } from './worktree-terminal-sleep-key'
import { WorktreeSleepStates } from './worktree-sleep-states'

it('invalidates only after a queryable local transition, including final sleep and cancellation', () => {
  const states = new WorktreeSleepStates()
  const local = hostSleepKey('local', 'w')
  const remote = hostSleepKey('runtime:other', 'w')
  const record = {
    worktreeId: 'w',
    generation: 1,
    ptyIds: [],
    terminalHandles: [],
    terminalHandlesByPtyId: {}
  }
  const snapshots: string[] = []
  states.onLocalChange(() => snapshots.push(states.localSnapshot(local)))
  states.set(local, { ...record, phase: 'stopping' })
  states.set(remote, { ...record, phase: 'sleeping' })
  states.set(local, { ...record, phase: 'partial' })
  states.set(local, { ...record, phase: 'sleeping' })
  states.delete(local)
  states.set(local, { ...record, phase: 'stopping' })
  states.delete(local)
  expect(snapshots).toEqual(['unknown', 'sleeping', 'awake', 'unknown', 'awake'])
  expect(states.hasWorktree('w')).toBe(true)
  states.clear()
  expect(states.hasWorktree('w')).toBe(false)
  expect(snapshots).toHaveLength(5)
  states.set(local, { ...record, phase: 'sleeping' })
  states.clear()
  expect(snapshots.slice(5)).toEqual(['sleeping', 'awake'])
})
