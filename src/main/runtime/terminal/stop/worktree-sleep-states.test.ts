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
  states.update(local, { ...record, phase: 'stopping' })
  states.update(remote, { ...record, phase: 'sleeping' })
  states.update(local, { ...record, phase: 'partial' })
  states.update(local, { ...record, phase: 'sleeping' })
  states.update(local)
  states.update(local, { ...record, phase: 'stopping' })
  states.update(local)
  expect(snapshots).toEqual(['unknown', 'sleeping', 'awake', 'unknown', 'awake'])
})
