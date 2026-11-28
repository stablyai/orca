import { beforeEach, describe, expect, it } from 'vitest'
import {
  askMainToStartPane,
  paneStartOwner,
  resetPaneStartOwnersForTests,
  settlePaneStartOwner,
  whenPaneStartOwnerSettles
} from './pane-start-owner'

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'

describe('pane start owner latch', () => {
  beforeEach(() => resetPaneStartOwnersForTests())

  it('settles once, from asking only, and wakes every waiting connect', () => {
    askMainToStartPane(paneKey)
    const woken: string[] = []
    whenPaneStartOwnerSettles(paneKey, () => woken.push('first'))
    const dropped = whenPaneStartOwnerSettles(paneKey, () => woken.push('dropped'))
    dropped()
    whenPaneStartOwnerSettles(paneKey, () => woken.push('remounted'))

    settlePaneStartOwner(paneKey, 'window')
    // Main's later answer cannot take back a start the window already ran.
    settlePaneStartOwner(paneKey, 'main')
    expect(paneStartOwner(paneKey)).toBe('window')
    expect(woken).toEqual(['first', 'remounted'])

    askMainToStartPane('other:22222222-2222-4222-8222-222222222222')
    settlePaneStartOwner('other:22222222-2222-4222-8222-222222222222', 'main')
    settlePaneStartOwner('other:22222222-2222-4222-8222-222222222222', 'window')
    expect(paneStartOwner('other:22222222-2222-4222-8222-222222222222')).toBe('main')
  })
})
