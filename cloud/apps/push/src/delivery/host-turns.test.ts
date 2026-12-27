import { describe, expect, it } from 'vitest'
import { HostTurns, HostTurnsFull, MAX_WAITING_PER_HOST } from './host-turns.js'
import { HostPacedPushStore } from './host-paced-push-store.js'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('HostTurns', () => {
  it('runs one host in arrival order without delaying another host', async () => {
    const turns = new HostTurns()
    const started: string[] = []
    let finishFirst = (): void => undefined
    const first = turns.run('a', () => {
      started.push('a1')
      return new Promise<void>((resolve) => (finishFirst = resolve))
    })
    const second = turns.run('a', async () => void started.push('a2'))
    const third = turns.run('a', async () => void started.push('a3'))
    await turns.run('b', async () => void started.push('b1'))
    expect(started).toEqual(['a1', 'b1'])
    finishFirst()
    await Promise.all([first, second, third])
    expect(started).toEqual(['a1', 'b1', 'a2', 'a3'])
    expect(turns.activeHosts).toBe(0)
  })

  it('refuses a host whose line is full, without refusing others, until the line moves', async () => {
    const turns = new HostTurns()
    let finishFirst = (): void => undefined
    const first = turns.run('a', () => new Promise<void>((resolve) => (finishFirst = resolve)))
    const line = Array.from({ length: MAX_WAITING_PER_HOST }, () =>
      turns.run('a', async () => 'ok')
    )
    await expect(turns.run('a', async () => 'late')).rejects.toBeInstanceOf(HostTurnsFull)
    await expect(turns.run('b', async () => 'other')).resolves.toBe('other')
    finishFirst()
    await first
    await expect(Promise.all(line)).resolves.toHaveLength(MAX_WAITING_PER_HOST)
    await expect(turns.run('a', async () => 'again')).resolves.toBe('again')
    expect(turns.activeHosts).toBe(0)
  })

  it('passes the turn on after a failure', async () => {
    const turns = new HostTurns()
    const failed = turns.run('a', async () => {
      throw new Error('down')
    })
    const next = turns.run('a', async () => 'ok')
    await expect(failed).rejects.toThrow('down')
    await expect(next).resolves.toBe('ok')
    expect(turns.activeHosts).toBe(0)
  })
})

describe('accepting a burst from one host', () => {
  it('holds one connection for that host and leaves the rest for others', async () => {
    const open: (() => void)[] = []
    const database = {
      dialect: 'postgres',
      transaction: () =>
        new Promise((resolve) => {
          open.push(() => resolve('queued'))
        })
    } as unknown as PushDatabase
    const store = new HostPacedPushStore(database)
    const alert = (seq: number) => ({
      notificationEpoch: 'epoch',
      notificationSeq: seq,
      title: 't',
      body: 'b'
    })
    const accept = (host: string, seq: number) =>
      store.accept(host, 'device', alert(seq) as unknown as Parameters<typeof store.accept>[2])
    const burst = Array.from({ length: 20 }, (_, seq) => accept('busy', seq))
    const other = accept('quiet', 1)
    await tick()
    expect(open).toHaveLength(2)
    open[1]?.()
    await expect(other).resolves.toBe('queued')
    for (let index = 0; index < 21; index++) {
      open[index]?.()
      await tick()
    }
    await expect(Promise.all(burst)).resolves.toHaveLength(20)
  })
})
