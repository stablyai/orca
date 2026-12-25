import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OrdinaryParkCaptureEpisodes,
  ordinaryParkCaptures,
  type OrdinaryParkCapture
} from './ordinary-park-capture-episodes'

const REMOTE_PARK = {
  key: 'workspace',
  worktreeId: 'repo::/remote/worktree',
  tabIds: ['tab-1', 'tab-2'],
  repos: [{ id: 'repo', connectionId: 'ssh-1', executionHostId: null }]
}
const PARKED = new Set([REMOTE_PARK.key])

/** Registers a tab whose capture stores its live output once the returned callback runs. */
function mountTab(tabId: string, stored: Map<string, string>, readOutput: () => string) {
  const finishSerialize: (() => void)[] = []
  const capture: OrdinaryParkCapture = async (signal) => {
    const output = readOutput()
    await new Promise<void>((resolve) => finishSerialize.push(resolve))
    if (!signal.aborted) {
      stored.set(tabId, output)
    }
  }
  ordinaryParkCaptures.set(tabId, capture)
  return () => finishSerialize.shift()?.()
}

afterEach(() => ordinaryParkCaptures.clear())

// Guards against losing the only client copy of remote scrollback when a park unmounts panes.
describe('OrdinaryParkCaptureEpisodes', () => {
  it('holds the park until every mounted tab is stored', async () => {
    const stored = new Map<string, string>()
    const finishFirst = mountTab('tab-1', stored, () => 'one')
    const finishSecond = mountTab('tab-2', stored, () => 'two')
    const onSettled = vi.fn()
    const episodes = new OrdinaryParkCaptureEpisodes(onSettled)

    expect(episodes.advance(REMOTE_PARK)).toBe('pending')
    finishFirst()
    await vi.waitFor(() => expect(stored.has('tab-1')).toBe(true))
    expect(episodes.advance(REMOTE_PARK)).toBe('pending')
    expect(onSettled).not.toHaveBeenCalled()
    finishSecond()
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce())

    expect(episodes.advance(REMOTE_PARK)).toBe('complete')
    expect(stored).toEqual(
      new Map([
        ['tab-1', 'one'],
        ['tab-2', 'two']
      ])
    )
  })

  it('discards a capture interrupted by a reveal and captures again on the next park', async () => {
    const stored = new Map<string, string>()
    let output = 'before reveal'
    const finish = mountTab('tab-1', stored, () => output)
    const onSettled = vi.fn()
    const episodes = new OrdinaryParkCaptureEpisodes(onSettled)
    const park = { ...REMOTE_PARK, tabIds: ['tab-1'] }

    episodes.advance(park)
    episodes.retain(new Set())
    output = 'after reveal'
    episodes.retain(PARKED)
    expect(episodes.advance(park)).toBe('pending')
    finish()
    finish()
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce())

    expect(stored.get('tab-1')).toBe('after reveal')
  })
})
