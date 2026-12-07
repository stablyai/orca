import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import {
  drainWorkerLifecycleCleanup,
  type WorkerLifecycleEntry
} from '../daemon-worker-lifecycle-startup'

it('keeps unfinished owned cleanup unknown within the existing daemon shutdown deadline', async () => {
  vi.useFakeTimers()
  const control = new Socket()
  const stream = new Socket()
  const entry: WorkerLifecycleEntry = {
    plan: {
      launchId: 'fixture-launch',
      helperPath: '/fixture/helper',
      socketRoot: '/fixture/root',
      codexNativePath: '/fixture/codex',
      launcherPaths: []
    },
    sessionId: 'fixture-session',
    control,
    stream,
    client: {
      clientId: 'fixture-client',
      controlSocket: control,
      streamSocket: stream,
      authenticatedPairEstablished: true
    },
    abort: new AbortController(),
    phase: 'closed'
  }
  const deferred = Promise.withResolvers<void>()
  const pending = new Map([[entry, deferred.promise]])
  const records: { event: string; details: Record<string, unknown> | undefined }[] = []
  let finished = false
  try {
    const draining = drainWorkerLifecycleCleanup(pending, {
      log: (event, details) => {
        records.push({ event, details })
      }
    }).then(() => {
      finished = true
    })
    await vi.advanceTimersByTimeAsync(3_999)
    expect(finished).toBe(false)
    expect(records).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await draining
    expect(records).toEqual([
      {
        event: 'worker-lifecycle-startup-cleanup-unknown',
        details: { sessionId: 'fixture-session', incarnationId: undefined }
      }
    ])
    expect(pending.has(entry)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    deferred.resolve()
    control.destroy()
    stream.destroy()
    vi.useRealTimers()
  }
})
