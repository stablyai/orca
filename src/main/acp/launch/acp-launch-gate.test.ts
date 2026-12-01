import { describe, expect, it } from 'vitest'
import { AcpLaunchGate } from './acp-launch-gate'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('AcpLaunchGate startup windows', () => {
  it('starts the next spawn only after the first one reached session/new', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const first = gate.enter(undefined)
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', first.signal)

    let secondSpawned = false
    const second = gate.enter(undefined)
    const secondWindow = gate.enterSpawnWindow('/home/agy', second.signal).then((release) => {
      secondSpawned = true
      return release
    })

    await flush()
    expect(secondSpawned).toBe(false)

    releaseFirst()
    const releaseSecond = await secondWindow
    expect(secondSpawned).toBe(true)

    releaseSecond()
    second.leave()
    first.leave()
  })

  it('keeps different accounts and different agents concurrent', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const otherGate = new AcpLaunchGate('Claude')
    const first = gate.enter(undefined)
    const other = otherGate.enter(undefined)
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', first.signal)
    const releaseOtherAccount = await gate.enterSpawnWindow('/home/agy-work', first.signal)
    const releaseOtherAgent = await otherGate.enterSpawnWindow('/home/agy', other.signal)

    releaseOtherAgent()
    releaseOtherAccount()
    releaseFirst()
    other.leave()
    first.leave()
  })

  it('releases a queued start when it aborts, and the next one still waits for the holder', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const first = gate.enter(undefined)
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', first.signal)

    const aborted = new AbortController()
    const second = gate.enter(aborted.signal)
    const waiting = gate.enterSpawnWindow('/home/agy', second.signal)
    aborted.abort(new Error('stop'))
    await expect(waiting).rejects.toThrow('stop')
    second.leave()

    let thirdSpawned = false
    const third = gate.enter(undefined)
    const thirdWindow = gate.enterSpawnWindow('/home/agy', third.signal).then((release) => {
      thirdSpawned = true
      return release
    })
    await flush()
    expect(thirdSpawned).toBe(false)

    releaseFirst()
    const releaseThird = await thirdWindow
    expect(thirdSpawned).toBe(true)
    releaseThird()
    third.leave()
    first.leave()
  })

  it('releases a held start when its signal aborts', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const held = new AbortController()
    const first = gate.enter(held.signal)
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', first.signal)

    let secondSpawned = false
    const second = gate.enter(undefined)
    const secondWindow = gate.enterSpawnWindow('/home/agy', second.signal).then((release) => {
      secondSpawned = true
      return release
    })
    await flush()
    expect(secondSpawned).toBe(false)

    held.abort(new Error('stop'))
    const releaseSecond = await secondWindow
    expect(secondSpawned).toBe(true)

    releaseSecond()
    releaseFirst()
    second.leave()
    first.leave()
  })
})
