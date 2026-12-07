import { once } from 'node:events'
import { spawnProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkerLifecycleBrokerShutdown } from './worker-lifecycle-broker-shutdown'

afterEach(() => vi.useRealTimers())

function startChild(onEnd: string) {
  const child = spawnProcess({
    program: process.execPath,
    args: [
      '-e',
      `process.on('SIGTERM', () => process.send('term')); process.stdin.resume();
       process.stdin.on('end', () => { ${onEnd} });
       setInterval(() => {}, 60_000); process.send('ready');`
    ],
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']
  })
  const exit = once(child, 'exit')
  return { child, exit }
}

it.skipIf(process.platform !== 'darwin')(
  'reaps the owned broker that ignores EOF and TERM',
  async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, exit } = startChild('')
    const shutdown = createWorkerLifecycleBrokerShutdown(child)
    try {
      expect(await once(child, 'message')).toEqual(['ready', undefined])
      shutdown()
      shutdown()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(child.killed).toBe(true)
      expect(await exit).toEqual([null, 'SIGKILL'])
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await exit
    }
  }
)

it.skipIf(process.platform !== 'darwin')(
  'preserves graceful EOF exit and cancels its signal deadline',
  async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, exit } = startChild('process.exit(0)')
    const shutdown = createWorkerLifecycleBrokerShutdown(child)
    try {
      expect(await once(child, 'message')).toEqual(['ready', undefined])
      shutdown()
      expect(await exit).toEqual([0, null])
      await vi.advanceTimersByTimeAsync(2_000)
      shutdown()
      expect(child.killed).toBe(false)
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await exit
    }
  }
)
