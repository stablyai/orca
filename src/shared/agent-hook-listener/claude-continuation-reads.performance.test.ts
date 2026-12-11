import { expect, it } from 'vitest'
import { ClaudeContinuationReads } from './claude-continuation-reads'

it('keeps latest-wins pending admission bounded by live panes and drops closed rows before stalled reads drain', async () => {
  for (const panes of [100, 1000]) {
    const reads = new ClaudeContinuationReads()
    let unblock!: () => void
    const stalled = new Promise<void>((resolve) => {
      unblock = resolve
    })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    let active = 0
    const initial = Array.from({ length: panes }, (_, index) =>
      reads.run(
        String(index),
        () => true,
        async () => {
          if (++active === 4) {
            markStarted()
          }
          await stalled
          return 'obsolete'
        }
      )
    )
    await started
    expect(reads.pendingCount).toBe(panes)
    const superseded: Promise<string | null>[] = [...initial]
    let latest: Promise<string | null>[] = []
    let obsoleteAdmissions = 0
    for (let revision = 0; revision < 5; revision++) {
      superseded.push(...latest)
      latest = Array.from({ length: panes }, (_, index) =>
        reads.run(
          String(index),
          () => true,
          async () => {
            obsoleteAdmissions++
            return 'obsolete'
          }
        )
      )
      expect(reads.pendingCount).toBe(panes)
    }
    expect((await Promise.all(superseded)).every((value) => value === null)).toBe(true)
    reads.clear()
    expect(reads.pendingCount).toBe(0)
    expect((await Promise.all(latest)).every((value) => value === null)).toBe(true)
    const survivor = reads.run(
      'survivor',
      () => true,
      async () => 'live'
    )
    unblock()
    expect(await survivor).toBe('live')
    expect(obsoleteAdmissions).toBe(0)
    expect(reads.pendingCount).toBe(0)
  }
})
