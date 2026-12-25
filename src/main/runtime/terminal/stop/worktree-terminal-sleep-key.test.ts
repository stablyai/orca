import { describe, expect, it } from 'vitest'
import { WorktreeSleepStateMap, hostSleepKey } from './worktree-terminal-sleep-key'

describe('WorktreeSleepStateMap', () => {
  it('keeps the worktree-id index consistent across WSL UNC paths, multi-host twins, in-place updates, delete, and clear', () => {
    const states = new WorktreeSleepStateMap<{ workerRelease?: { stopped: boolean } }>()

    // WSL UNC paths normalize non-idempotently (Linux tail case must be preserved once).
    const wslId = 'repo::\\\\wsl.localhost\\Ubuntu\\home\\Alice\\Proj'
    const wslKey = hostSleepKey('local', wslId)
    states.set(wslKey, {})
    expect(states.hasWorktree(wslId)).toBe(true)
    expect(states.delete(wslKey)).toBe(true)
    expect(states.hasWorktree(wslId)).toBe(false)

    // Multi-host twins share one worktree bucket; deleting one host preserves the other.
    const localTwin = hostSleepKey('local', 'twin-wt')
    const remoteTwin = hostSleepKey('ssh:remote-1', 'twin-wt')
    const localState: { workerRelease?: { stopped: boolean } } = {}
    states.set(localTwin, localState)
    states.set(remoteTwin, { workerRelease: { stopped: true } })

    expect(states.hasWorktree('twin-wt', (state) => !state.workerRelease?.stopped)).toBe(true)

    // In-place workerRelease mutation must be reflected immediately on lookup.
    localState.workerRelease = { stopped: true }
    expect(states.hasWorktree('twin-wt', (state) => !state.workerRelease?.stopped)).toBe(false)
    expect(states.hasWorktree('twin-wt')).toBe(true)

    expect(states.delete(localTwin)).toBe(true)
    expect(states.hasWorktree('twin-wt')).toBe(true)
    expect(states.delete(remoteTwin)).toBe(true)
    expect(states.hasWorktree('twin-wt')).toBe(false)

    states.set(hostSleepKey('local', 'wt-a'), {})
    states.clear()
    expect(states.size).toBe(0)
    expect(states.hasWorktree('wt-a')).toBe(false)
  })
})
