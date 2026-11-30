import { describe, expect, it } from 'vitest'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import { WorkerThreadExecTracker } from './worker-thread-child-exec-tracker'
import { usesReadOnlyGitHost } from './worker-thread-child-process'

describe('child process host routing', () => {
  it('keeps mutation commands out of the utility host', () => {
    expect(usesReadOnlyGitHost({ program: 'git', args: ['status'] })).toBe(true)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['commit'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['checkout'] })).toBe(false)
  })

  it('syncs the current environment after a worker respawns', () => {
    const tracker = new WorkerThreadExecTracker()
    const sent: unknown[] = []
    const worker = { postMessage: (message: unknown) => sent.push(message) } as WorkerRequestTransport
    tracker.resetForFreshWorker()
    tracker.syncEnvIfNeeded(worker)
    expect(sent).toHaveLength(1)
  })
})
