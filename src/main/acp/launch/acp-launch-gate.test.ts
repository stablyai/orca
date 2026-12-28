import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpLaunchGate } from './acp-launch-gate'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpLaunchGate startup windows', () => {
  it('refuses a non-interrupting switch without canceling a pending launch', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const start = gate.enter(undefined)
    try {
      await expect(
        gate.run(
          async () => {},
          async () => {},
          { refuseIfStarting: true }
        )
      ).rejects.toThrow('Antigravity is starting a chat')
      expect(start.signal.aborted).toBe(false)
    } finally {
      start.leave()
    }
  })

  it('serializes same-account starts in FIFO order while keeping other accounts and agents concurrent', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const otherGate = new AcpLaunchGate('Other')
    const order: string[] = []

    const releaseFirst = await gate.enterSpawnWindow('/home/agy')
    order.push('first')
    const releaseOtherAccount = await gate.enterSpawnWindow('/home/agy-work')
    const releaseOtherAgent = await otherGate.enterSpawnWindow('/home/agy')

    const second = gate.enterSpawnWindow('/home/agy').then((release) => {
      order.push('second')
      return release
    })
    const third = gate.enterSpawnWindow('/home/agy').then((release) => {
      order.push('third')
      return release
    })

    await flush()
    expect(order).toEqual(['first'])

    releaseFirst()
    const releaseSecond = await second
    expect(order).toEqual(['first', 'second'])

    releaseSecond()
    const releaseThird = await third
    expect(order).toEqual(['first', 'second', 'third'])

    releaseThird()
    releaseOtherAccount()
    releaseOtherAgent()
  })

  it('ejects an aborted waiter without waking later waiters or deadlocking the queue', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const releaseFirst = await gate.enterSpawnWindow('/home/agy')

    const aborted = new AbortController()
    const second = gate.enterSpawnWindow('/home/agy', aborted.signal)
    let thirdGranted = false
    const third = gate.enterSpawnWindow('/home/agy').then((release) => {
      thirdGranted = true
      return release
    })

    aborted.abort(new Error('cancelled'))
    await expect(second).rejects.toThrow('cancelled')
    await flush()
    expect(thirdGranted).toBe(false)

    releaseFirst()
    const releaseThird = await third
    expect(thirdGranted).toBe(true)
    releaseThird()
  })

  it('keeps a held window closed on abort until cleanup releases it', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const held = new AbortController()
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', held.signal)

    let secondGranted = false
    const second = gate.enterSpawnWindow('/home/agy').then((release) => {
      secondGranted = true
      return release
    })

    held.abort(new Error('timeout'))
    await flush()
    // The aborted child may still be closing; the next start must wait for cleanup release.
    expect(secondGranted).toBe(false)

    releaseFirst()
    const releaseSecond = await second
    expect(secondGranted).toBe(true)
    releaseSecond()
  })

  it('does not deadlock gate.run() when a waiter is queued behind a retained open', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const releaseFirst = await gate.enterSpawnWindow('/home/agy')
    const exited = new Set<() => void>()
    const connection = {
      onExit: (listener: () => void) => {
        exited.add(listener)
        return () => exited.delete(listener)
      },
      close: async () => {
        exited.forEach((listener) => listener())
        releaseFirst()
        return true
      }
    }
    gate.retain(connection)

    const waiterGate = gate.enter(undefined)
    const waiter = gate
      .enterSpawnWindow('/home/agy', waiterGate.signal)
      .finally(() => waiterGate.leave())

    let workRan = false
    await gate.run(
      async () => {},
      async () => {
        workRan = true
      }
    )

    await expect(waiter).rejects.toThrow()
    expect(workRan).toBe(true)
  })
})
