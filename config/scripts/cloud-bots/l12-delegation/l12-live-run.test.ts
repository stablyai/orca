import { afterEach, describe, expect, it, vi } from 'vitest'
import type { L12Options } from './l12-driver'
import type { L12RunEvidence } from './l12-evidence'
import { InMemoryL12Host } from './l12-in-memory-host.test-fixture'
import { runL12Live } from './l12-live-run'

const OPTIONS: L12Options = {
  repo: 'id:repo_a',
  account: 'org_l12',
  spec: 'add pilot/l12.txt',
  workerTimeoutMs: 60_000,
  settleTimeoutMs: 60_000,
  pollMs: 1_000
}

describe('the live run order', () => {
  let host: InMemoryL12Host | null = null

  afterEach(() => host?.dispose())

  it('checks the target pin before any harness exists, so an unpinned --repo starts nothing', async () => {
    const createHarness = vi.fn()
    const run = runL12Live({
      verify: async () => {
        throw new Error('--repo does not resolve to --clone.')
      },
      createHarness,
      runs: ['R1'],
      options: OPTIONS,
      write: () => '',
      log: () => {}
    })
    await expect(run).rejects.toThrow(/does not resolve/)
    expect(createHarness).not.toHaveBeenCalled()
  })

  it('writes the evidence as it goes, and lists leftovers without deleting them', async () => {
    const live = new InMemoryL12Host()
    host = live
    const start = vi.spyOn(live, 'start')
    const writes: L12RunEvidence[] = []
    const lines: string[] = []
    const ok = await runL12Live({
      verify: async () => {
        // The pin is checked before the first start.
        expect(start).not.toHaveBeenCalled()
        return { leftovers: ['refs/heads/l12-unpushed-old'] }
      },
      createHarness: () => live,
      runs: ['R4'],
      options: OPTIONS,
      write: (_run, evidence) => {
        writes.push(structuredClone(evidence))
        return '/evidence/R4.json'
      },
      log: (line) => lines.push(line)
    })
    expect(ok).toBe(true)
    expect(writes.length).toBeGreaterThan(5)
    // The scratch refs were on disk before the start, and the attempt right after it.
    const firstStart = writes.findIndex((e) => e.entries.some((x) => x.step === 'receipt'))
    expect(writes[firstStart - 1]?.scratchRefs).toHaveLength(2)
    expect(writes.find((e) => e.attempts.length > 0)?.attempts).toHaveLength(1)
    expect(lines[0]).toContain('left in place')
    expect(lines.join('\n')).toContain('cleanup-branches --evidence /evidence/R4.json --apply')
  })
})
