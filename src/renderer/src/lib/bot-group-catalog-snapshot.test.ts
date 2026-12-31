import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  publishBotGroups,
  readBotGroupOfferGeneration,
  readBotGroupOfferGenerationEpoch,
  readBotGroups,
  readKnownBotGroupOfferGeneration,
  recordBotGroupOfferGeneration,
  subscribeToBotGroupChanges
} from './bot-group-catalog-snapshot'

describe('bot-group-catalog-snapshot offer generations', () => {
  it('changes snapshot identity and notifies subscribers when only offerGenerations change', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToBotGroupChanges(listener)
    try {
      publishBotGroups([], LOCAL_EXECUTION_HOST_ID, {})
      const initial = readBotGroups()
      listener.mockClear()

      // Same empty group list and same generations: stable reference, no notification.
      publishBotGroups([], LOCAL_EXECUTION_HOST_ID, {})
      expect(readBotGroups()).toBe(initial)
      expect(listener).not.toHaveBeenCalled()

      // Same empty group list, but generation bumped to 2: MUST notify AND change snapshot identity.
      publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-1': 2 })
      const bumped = readBotGroups()
      expect(bumped).not.toBe(initial)
      expect(listener).toHaveBeenCalledTimes(1)
      expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-1')).toBe(2)

      // Same generation again: stable reference, no duplicate notification.
      publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-1': 2 })
      expect(readBotGroups()).toBe(bumped)
      expect(listener).toHaveBeenCalledTimes(1)

      // Generation cleared back to empty: new identity, notifies, and defaults to 1.
      publishBotGroups([], LOCAL_EXECUTION_HOST_ID, {})
      expect(readBotGroups()).not.toBe(bumped)
      expect(listener).toHaveBeenCalledTimes(2)
      expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-1')).toBe(1)
    } finally {
      unsubscribe()
    }
  })

  it('ignores a delayed per-offer generation lookup after a newer bulk list is published', () => {
    publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-race': 1 }, true)
    const startedEpoch = readBotGroupOfferGenerationEpoch(LOCAL_EXECUTION_HOST_ID)

    // Newer authoritative bulk list arrives while single-offer lookup is in flight.
    publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-race': 3 }, false)
    expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-race')).toBe(3)

    // Delayed lookup from startedEpoch carrying older generation 2 must NOT roll back to 2 and must report discarded.
    expect(
      recordBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-race', 2, startedEpoch)
    ).toBe(false)
    expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-race')).toBe(3)

    // Intervening bulk update that still omits an offer discards its in-flight reply and reports false so the caller can recover.
    publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-other': 2 }, true)
    const omittedEpoch = readBotGroupOfferGenerationEpoch(LOCAL_EXECUTION_HOST_ID)
    publishBotGroups([], LOCAL_EXECUTION_HOST_ID, { 'offer-other': 3 }, true)
    expect(
      recordBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-omitted', 2, omittedEpoch)
    ).toBe(false)
    expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-omitted')).toBe(1)

    // A lookup started at the current epoch applies normally and returns true; authoritative clear resets to 1.
    const freshEpoch = readBotGroupOfferGenerationEpoch(LOCAL_EXECUTION_HOST_ID)
    expect(
      recordBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-omitted', 2, freshEpoch)
    ).toBe(true)
    expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-omitted')).toBe(2)

    publishBotGroups([], LOCAL_EXECUTION_HOST_ID, {}, false)
    expect(readBotGroupOfferGeneration(LOCAL_EXECUTION_HOST_ID, 'offer-omitted')).toBe(1)
  })

  it('returns undefined before any live list answers and advances the epoch when a single-offer lookup changes a generation', () => {
    const unlistedHost = 'runtime:unlisted-host-test' as const
    expect(readKnownBotGroupOfferGeneration(unlistedHost, 'offer-unlisted')).toBeUndefined()

    // Once a completed untruncated live list answers, absent offers default to generation 1.
    publishBotGroups([], unlistedHost, {}, false)
    expect(readKnownBotGroupOfferGeneration(unlistedHost, 'offer-unlisted')).toBe(1)

    // When a single-offer lookup records a new generation, epoch advances so an older in-flight bulk list skips overwriting it.
    const epochBeforeList = readBotGroupOfferGenerationEpoch(unlistedHost)
    expect(recordBotGroupOfferGeneration(unlistedHost, 'offer-x', 2, epochBeforeList)).toBe(true)
    const epochAfterLookup = readBotGroupOfferGenerationEpoch(unlistedHost)
    expect(epochAfterLookup).toBeGreaterThan(epochBeforeList)

    // Same-value write does not bump the epoch unnecessarily.
    expect(recordBotGroupOfferGeneration(unlistedHost, 'offer-x', 2, epochAfterLookup)).toBe(true)
    expect(readBotGroupOfferGenerationEpoch(unlistedHost)).toBe(epochAfterLookup)

    // Publishing groups without generation args (what refreshBotHostGroups does on epoch mismatch) preserves generation 2.
    publishBotGroups([], unlistedHost)
    expect(readKnownBotGroupOfferGeneration(unlistedHost, 'offer-x')).toBe(2)

    // Truncated live list returns undefined for omitted offers.
    publishBotGroups([], unlistedHost, { 'offer-other': 3 }, true)
    expect(readKnownBotGroupOfferGeneration(unlistedHost, 'offer-missing')).toBeUndefined()
  })
})
