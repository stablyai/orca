import { describe, expect, it } from 'vitest'
import { nextUsageRefreshStep, type PendingUsageRefresh } from './usage-widget-refresh-request'

type Input = Parameters<typeof nextUsageRefreshStep>[1]

// Feeds each step's pending into the next, as the Usage tab's effect does across renders.
function run(start: PendingUsageRefresh, inputs: Input[]) {
  let pending: PendingUsageRefresh | null = start
  const picks: string[] = []
  let refreshedOn: string | null | undefined
  for (const input of inputs) {
    if (!pending) {
      break
    }
    const step = nextUsageRefreshStep(pending, input)
    pending = step.pending
    if (step.pick) {
      picks.push(step.pick)
    }
    if (step.refresh) {
      refreshedOn = input.shownHostId
    }
  }
  return { pending, picks, refreshedOn }
}

describe('nextUsageRefreshStep', () => {
  it('keeps the widget desktop through a cold start and refreshes it, not the fallback shown first', () => {
    const result = run({ hostId: 'b', picked: false }, [
      { pairedHostIds: null, selectableHostIds: [], shownHostId: 'a', connected: true },
      {
        pairedHostIds: ['a', 'b'],
        selectableHostIds: ['a', 'b'],
        shownHostId: 'a',
        connected: true
      },
      {
        pairedHostIds: ['a', 'b'],
        selectableHostIds: ['a', 'b'],
        shownHostId: 'b',
        connected: true
      }
    ])
    expect(result).toEqual({ pending: null, picks: ['b'], refreshedOn: 'b' })
  })

  it('pins the widget desktop when it is already shown, so it is refreshed once connected', () => {
    const result = run({ hostId: 'b', picked: false }, [
      {
        pairedHostIds: ['a', 'b'],
        selectableHostIds: ['a', 'b'],
        shownHostId: 'b',
        connected: false
      },
      {
        pairedHostIds: ['a', 'b'],
        selectableHostIds: ['a', 'b'],
        shownHostId: 'b',
        connected: true
      }
    ])
    expect(result).toEqual({ pending: null, picks: ['b'], refreshedOn: 'b' })
  })

  it('falls back to the shown desktop once the catalog confirms the widget desktop is gone', () => {
    const result = run({ hostId: 'gone', picked: false }, [
      { pairedHostIds: ['a'], selectableHostIds: ['a'], shownHostId: 'a', connected: true }
    ])
    expect(result).toEqual({ pending: null, picks: [], refreshedOn: 'a' })
  })
})
