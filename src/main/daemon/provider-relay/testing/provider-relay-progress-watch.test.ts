import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'
import { watchRelayProgress } from '../provider-relay-progress-watch'

it('observes real output and ack progress once, preserves pooled waiters and releases backpressure/close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'relay-progress-'))
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let exit = (_result: { code: number; signal: null; processless: boolean }) => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the managed-process members read by ProviderRelay are needed.
  const managed = {
    child: { stdout, stdin, pid: 4242 },
    onExit: (listener: typeof exit) => {
      exit = listener
    },
    stderrTail: () => '',
    close: async () => ({ root: 'exited', tree: null })
  } as unknown as ManagedProviderProcess
  const relay = new ProviderRelay({
    relayId: 'tail',
    chatKey: 'chat',
    managed,
    spoolPath: join(root, 'tail.ndjson'),
    onSettled: () => {},
    onDetached: () => {}
  })
  const controlSocket = new Socket()
  const streamSocket = new Socket()
  const notices: unknown[] = []
  streamSocket.write = (data) => {
    notices.push(JSON.parse(String(data)))
    return true
  }
  const client = {
    controlSocket,
    streamSocket,
    clientId: 'app',
    authenticatedPairEstablished: true
  }
  const relays = new Map([['tail', relay]])
  const watch = (watchId: string) => {
    const info = relay.info()
    watchRelayProgress(relays, client, {
      relayId: 'tail',
      watchId,
      cursor: [info.ackedSeq, info.nextSeq, info.outputEnded === true]
    })
  }
  try {
    exit({ code: 143, signal: null, processless: false })
    for (let i = 0; i < 1024; i++) {
      watch(`budget-${i}`)
    }
    expect(() => watch('overflow')).toThrow('Relay progress watch limit reached')
    expect(controlSocket.listenerCount('close')).toBe(1)
    controlSocket.emit('close')
    expect(relay.progressChanged).toBeUndefined()
    expect(controlSocket.listenerCount('close')).toBe(0)
    watch('chat-a')
    watch('chat-b')
    relay.ack(0)
    expect(notices).toEqual([])
    stdout.write('{"synthetic":"tail after root exit"}\n')
    expect(notices).toEqual([
      { type: 'event', event: 'relayProgress', sessionId: 'tail', payload: { watchId: 'chat-a' } },
      { type: 'event', event: 'relayProgress', sessionId: 'tail', payload: { watchId: 'chat-b' } }
    ])
    expect(relay.progressChanged).toBeUndefined()
    notices.length = 0
    watch('ack')
    relay.ack(1)
    expect(notices).toHaveLength(1)
    expect(relay.progressChanged).toBeUndefined()
    notices.length = 0
    const beforeEnded = relay.info()
    stdout.end()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(relay.stdoutEnded).toBe(true)
    watchRelayProgress(relays, client, {
      relayId: 'tail',
      watchId: 'finished-before-watch',
      cursor: [beforeEnded.ackedSeq, beforeEnded.nextSeq, false]
    })
    expect(notices).toEqual([
      {
        type: 'event',
        event: 'relayProgress',
        sessionId: 'tail',
        payload: { watchId: 'finished-before-watch' }
      }
    ])
    notices.length = 0
    let unread = 2 * 1024 * 1024
    Object.defineProperty(streamSocket, 'writableLength', { get: () => unread })
    watch('cancel')
    watch('remove')
    relays.delete('tail')
    relay.progressChanged?.()
    expect(notices).toEqual([])
    expect(relay.progressChanged).toBeUndefined()
    relays.set('tail', relay)
    watch('successor')
    expect(streamSocket.listenerCount('drain')).toBe(1)
    watchRelayProgress(relays, client, { relayId: 'tail', watchId: 'cancel', cursor: null })
    unread = 0
    streamSocket.emit('drain')
    expect(notices).toEqual([
      { type: 'event', event: 'relayProgress', sessionId: 'tail', payload: { watchId: 'remove' } }
    ])
    expect(relay.progressChanged).toBeTypeOf('function')
    watchRelayProgress(relays, client, { relayId: 'tail', watchId: 'successor', cursor: null })
    expect(relay.progressChanged).toBeUndefined()
    expect(streamSocket.listenerCount('drain')).toBe(0)
    relays.set('tail', relay)
    watch('close')
    controlSocket.emit('close')
    expect(relay.progressChanged).toBeUndefined()
    expect(streamSocket.listenerCount('drain')).toBe(0)
    expect(controlSocket.listenerCount('close')).toBe(0)
  } finally {
    controlSocket.destroy()
    streamSocket.destroy()
    await relay.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
