import { describe, expect, it } from 'vitest'
import { BrowserScreencastGuestReplacements } from './browser-screencast-guest-replacement'

type Stream = {
  stopping: boolean
  started: Promise<{ done: Promise<void>; stop: () => void }>
}

function streamRecord(): { record: Stream; stopped: () => boolean } {
  let stopped = false
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const session = {
    done,
    stop: () => {
      stopped = true
      resolveDone()
    }
  }
  const record: Stream = { started: Promise.resolve(session), stopping: false }
  return { record, stopped: () => stopped }
}

describe('BrowserScreencastGuestReplacements', () => {
  it('stops the old stream before the swap and holds new viewers until the swap is done', async () => {
    const active = new Map<string, Stream>()
    const old = streamRecord()
    active.set('page', old.record)
    const replacements = new BrowserScreencastGuestReplacements(active)
    const events: string[] = []
    let finishSwap!: () => void
    const replaced = replacements.replace('page', async () => {
      events.push(old.stopped() ? 'swap after stop' : 'swap before stop')
      // The old stream's record leaves the map once its session is done, as browserScreencast does.
      active.delete('page')
      await new Promise<void>((resolve) => {
        finishSwap = resolve
      })
      events.push('swapped')
    })
    const joined = replacements.settle('page').then(() => {
      events.push(`viewer joined ${active.has('page') ? 'old' : 'fresh'}`)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['swap after stop'])
    finishSwap()
    await Promise.all([replaced, joined])
    expect(events).toEqual(['swap after stop', 'swapped', 'viewer joined fresh'])
  })

  it('holds new viewers off a stream that failed while still starting', async () => {
    const active = new Map<string, Stream>()
    const { record } = streamRecord()
    const session = await record.started
    let finishStart!: () => void
    // Mirrors failStream before startup resolves.
    const starting: Stream = {
      stopping: true,
      started: new Promise((resolve) => {
        finishStart = () => resolve(session)
      })
    }
    active.set('page', starting)
    let joined: string | null = null
    const settled = new BrowserScreencastGuestReplacements(active).settle('page').then(() => {
      joined = active.has('page') ? 'stopping' : 'fresh'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(joined).toBeNull()
    finishStart()
    session.stop()
    await session.done
    active.delete('page')
    await settled
    expect(joined).toBe('fresh')
  })

  it('runs overlapping swaps of one page in the order they were asked for', async () => {
    const replacements = new BrowserScreencastGuestReplacements(new Map<string, Stream>())
    const events: string[] = []
    let finishFirst!: () => void
    const first = replacements.replace('page', async () => {
      events.push('first started')
      await new Promise<void>((resolve) => {
        finishFirst = resolve
      })
      events.push('first done')
    })
    const second = replacements.replace('page', async () => {
      events.push('second started')
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['first started'])
    finishFirst()
    await Promise.all([first, second])
    expect(events).toEqual(['first started', 'first done', 'second started'])
  })
})
