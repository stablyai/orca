import { expect, it, onTestFinished, vi } from 'vitest'
import { createHarness } from './agent-model-catalog-persistence-test-support'

it('re-lists an expired Claude catalog only on demand, once for ten waiting reads', async () => {
  const clock = { now: 1_000_000 }
  const harness = createHarness({
    agent: 'claude',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await harness.service.prewarm()
  const read = () => harness.service.read({ agent: 'claude', waitForListing: true })
  clock.now += 15 * 60_000 - 1
  await read()
  expect(harness.runs).toHaveLength(1)

  clock.now += 60 * 60_000
  await Promise.resolve()
  expect(harness.runs).toHaveLength(1)

  harness.listed.push('model-c')
  const reads = await Promise.all(Array.from({ length: 10 }, read))
  expect(harness.runs).toHaveLength(2)
  for (const result of reads) {
    expect(result.origin === 'unknown' ? [] : result.models.map((m) => m.id)).toEqual([
      'model-a',
      'model-b',
      'model-c'
    ])
  }
})

it('keeps an only-old Claude catalog, configured default included, identical while it re-lists', async () => {
  const clock = { now: 1_000_000 }
  let release: (() => void) | undefined
  const harness = createHarness({
    agent: 'claude',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    configured: { model: 'model-b' },
    gate: () => (release ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve())
  })
  onTestFinished(() => release?.())
  await harness.service.prewarm()
  const shown = async () => {
    const result = await harness.service.read({ agent: 'claude' })
    return result.origin === 'unknown'
      ? null
      : {
          rows: result.models.map((m) => [m.id, m.isDefault]),
          namesConfigured: result.listingNamesConfiguredModel
        }
  }
  const before = await shown()
  expect(before?.rows).toEqual([
    ['model-a', false],
    ['model-b', true]
  ])

  clock.now += 15 * 60_000
  release = () => {}
  const pending = harness.service.read({ agent: 'claude', waitForListing: true })
  await vi.waitFor(() => expect(harness.runs).toHaveLength(2))
  expect(harness.store.isListing(harness.fingerprint)).toBe(true)
  expect(await shown()).toEqual(before)

  release()
  await pending
  expect(await shown()).toEqual(before)

  harness.store.observeInputs(harness.fingerprint, 'stamp-v2')
  expect((await shown())?.rows).toEqual([
    ['model-a', false],
    ['model-b', false]
  ])
})
