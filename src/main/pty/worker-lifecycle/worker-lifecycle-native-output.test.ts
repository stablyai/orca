import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'
import { observeWorkerLifecycleNativeOutput } from './worker-lifecycle-native-output'
import type { WorkerLifecycleNativeEvent } from './worker-lifecycle-native-protocol'

it('closes the private input pipe when a decoded event throws, before delivering the next frame', async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const received: WorkerLifecycleNativeEvent[] = []
  const ready = { type: 'ready', protocol: 2, pid: 123, version: 42 }
  const receipt = { type: 'request', id: 'r1', operation: 'receipt', requestId: 'done1' }
  const ended = once(stdin, 'end')
  stdin.resume()
  try {
    observeWorkerLifecycleNativeOutput(
      { stdin, stdout, stderr },
      (event) => {
        received.push(event)
        throw new Error('Native event admission failed')
      },
      () => stdin.end()
    )
    // Both records arrive in one real stream write, as they can from the native child.
    expect(() =>
      stdout.write(`${JSON.stringify(ready)}\n${JSON.stringify(receipt)}\n`)
    ).not.toThrow()
    await ended
    expect(stdin.writableEnded).toBe(true)
    expect(received).toEqual([ready])
  } finally {
    stdin.destroy()
    stdout.destroy()
    stderr.destroy()
  }
})
