import { describe, expect, it } from 'vitest'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { getDefaultOnboardingState } from '../../../shared/onboarding/onboarding-defaults'
import { advanceOnboardingSettlement, ONBOARDING_SETTLE_MS } from './onboarding-settlement'

function fakeStore(ui: Partial<PersistedUIState>, closedAt: number | null) {
  const base = getDefaultPersistedState('/home/test').ui
  let current: PersistedUIState = { ...base, ...ui }
  return {
    getOnboarding: () => ({ ...getDefaultOnboardingState(), closedAt }),
    getOnboardingProgress: () => current,
    updateUI: (updates: Partial<PersistedUIState>) => {
      current = { ...current, ...updates }
    },
    read: () => current
  }
}

describe('advanceOnboardingSettlement', () => {
  const closedAt = 1_000_000

  it('leaves profiles saved before the rule alone', () => {
    const store = fakeStore({}, closedAt)
    advanceOnboardingSettlement(store, closedAt + ONBOARDING_SETTLE_MS * 10)
    expect(store.read().onboardingSettled).toBeUndefined()
    expect(store.read().launchesSinceOnboardingClosed).toBeUndefined()
  })

  it('does not count launches before onboarding closes', () => {
    const store = fakeStore({ onboardingSettled: false }, null)
    advanceOnboardingSettlement(store, closedAt)
    expect(store.read().launchesSinceOnboardingClosed).toBeUndefined()
  })

  it('counts a retried runtime launch once, even across a profile reload', () => {
    const store = fakeStore({ onboardingSettled: false }, closedAt)
    const now = closedAt + ONBOARDING_SETTLE_MS
    advanceOnboardingSettlement(store, now, 'first')
    const replacement = fakeStore(store.read(), closedAt)
    advanceOnboardingSettlement(replacement, now, 'first')
    expect(replacement.read().launchesSinceOnboardingClosed).toBe(1)
    expect(replacement.read().onboardingSettled).toBe(false)
    advanceOnboardingSettlement(replacement, now, 'next')
    expect(replacement.read().onboardingSettled).toBe(true)
  })

  it('does not count a replacement child after the wizard closes on the same launch', () => {
    const store = fakeStore({ onboardingSettled: false }, null)
    advanceOnboardingSettlement(store, closedAt, 'first')
    const replacement = fakeStore(store.read(), closedAt)
    advanceOnboardingSettlement(replacement, closedAt + 1, 'first')
    expect(replacement.read().launchesSinceOnboardingClosed).toBeUndefined()
  })

  it('settles on the second launch after close once 24h passed', () => {
    const store = fakeStore({ onboardingSettled: false }, closedAt)
    advanceOnboardingSettlement(store, closedAt + ONBOARDING_SETTLE_MS)
    expect(store.read().onboardingSettled).toBe(false)
    advanceOnboardingSettlement(store, closedAt + ONBOARDING_SETTLE_MS)
    expect(store.read().onboardingSettled).toBe(true)
  })

  it('waits for 24h even after many launches without redundant writes', () => {
    const store = fakeStore({ onboardingSettled: false }, closedAt)
    let writes = 0
    const trackedStore = {
      ...store,
      updateUI: (updates: Partial<PersistedUIState>) => {
        writes += 1
        store.updateUI(updates)
      }
    }
    for (let i = 0; i < 5; i++) {
      advanceOnboardingSettlement(trackedStore, closedAt + ONBOARDING_SETTLE_MS - 1)
    }
    expect(store.read().onboardingSettled).toBe(false)
    expect(store.read().launchesSinceOnboardingClosed).toBe(2)
    expect(writes).toBe(2)
    advanceOnboardingSettlement(trackedStore, closedAt + ONBOARDING_SETTLE_MS)
    expect(store.read().onboardingSettled).toBe(true)
    expect(writes).toBe(3)
  })

  it('recovers from non-finite or negative saved launch counts', () => {
    const store = fakeStore(
      { onboardingSettled: false, launchesSinceOnboardingClosed: Number.NaN },
      closedAt
    )
    advanceOnboardingSettlement(store, closedAt + ONBOARDING_SETTLE_MS)
    expect(store.read().launchesSinceOnboardingClosed).toBe(1)
    expect(store.read().onboardingSettled).toBe(false)
    advanceOnboardingSettlement(store, closedAt + ONBOARDING_SETTLE_MS)
    expect(store.read().launchesSinceOnboardingClosed).toBe(2)
    expect(store.read().onboardingSettled).toBe(true)
  })
})
