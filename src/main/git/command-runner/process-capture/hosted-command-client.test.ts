import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { HostedCommandClient } from './hosted-command-client'
import type { HostedCommandMessage, HostedCommandRequest } from './hosted-command-protocol'

const read: Omit<HostedCommandRequest, 'id'> = {
  command: 'git',
  args: ['rev-parse', 'HEAD'],
  cwd: '/',
  env: {},
  encoding: 'utf8',
  maxBuffer: 4096,
  timeout: 20
}

class CommandHost extends EventEmitter {
  messages: HostedCommandMessage[] = []
  killed = false

  postMessage(message: HostedCommandMessage): void {
    this.messages.push(message)
  }

  kill(): boolean {
    this.killed = true
    return true
  }
}

afterEach(() => vi.useRealTimers())

it('returns the read slot when the host disappears before acknowledging the launch', async () => {
  const host = new CommandHost()
  const client = new HostedCommandClient(() => host)
  expect(client.run(read, {})).toBeUndefined()
  host.emit('message', { type: 'ready' })
  const slot = Promise.withResolvers<void>()
  const result = client.run(read, { onChildTerminated: () => slot.resolve() })
  host.emit('exit', 1)
  await expect(result).rejects.toThrow('git command host stopped before replying')
  await slot.promise
  expect(host.messages.map((message) => message.type)).toEqual(['run'])
  expect(client.run(read, {})).toBeUndefined()
})

it('retires a host that loses both the result and the close notification', async () => {
  vi.useFakeTimers()
  const host = new CommandHost()
  const client = new HostedCommandClient(() => host)
  client.run(read, {})
  host.emit('message', { type: 'ready' })
  let slotReturned = false
  const result = client.run(read, {
    onChildTerminated: () => {
      slotReturned = true
    }
  })
  const timedOut = expect(result).rejects.toThrow('git timed out')
  await vi.advanceTimersByTimeAsync(20)
  await timedOut
  expect(slotReturned).toBe(false)
  expect(host.messages.map((message) => message.type)).toEqual(['run', 'cancel'])
  await vi.advanceTimersByTimeAsync(5_000)
  expect(host.killed).toBe(true)
  expect(slotReturned).toBe(true)
})
