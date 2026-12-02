import { afterEach, describe, expect, it } from 'vitest'
import { l12DelegationBranch, runL12, type L12Options } from './l12-driver'
import { redact } from './l12-evidence'
import { InMemoryL12Host } from './l12-in-memory-host.test-fixture'

const OPTIONS: L12Options = {
  repo: 'id:repo_a',
  account: 'org_l12',
  spec: 'add pilot/l12.txt',
  workerTimeoutMs: 60_000,
  settleTimeoutMs: 60_000,
  pollMs: 1_000
}

describe('L12 driver against the in-memory C1d Sandbox Control', () => {
  let host: InMemoryL12Host

  afterEach(() => host.dispose())

  const failed = (evidence: Awaited<ReturnType<typeof runL12>>) =>
    evidence.checks.filter((c) => !c.ok)

  it('R1: the desktop is away while the worker finishes, then consumes it once', async () => {
    host = new InMemoryL12Host('desktop')
    const evidence = await runL12('R1', host, OPTIONS)
    expect(failed(evidence)).toEqual([])
    expect(evidence.ok).toBe(true)
    const steps = evidence.entries.map((e) => e.step)
    expect(steps).toEqual(
      expect.arrayContaining([
        'receipt',
        'host down',
        'SC GET (succeeded)',
        'host up',
        'local rows settled',
        'SC GET after reconnect',
        'GitHub branch',
        'local rows after a second restart'
      ])
    )
    const attempt = [...host.sc.attempts.values()][0]!.attempt
    expect(attempt.consumedGeneration).not.toBeNull()
    expect(evidence.attempts).toEqual([attempt.attemptId])
    expect(evidence.pushedBranches).toEqual([l12DelegationBranch(attempt.attemptId)])
  })

  it('R2: the same against the paired orcad host', async () => {
    host = new InMemoryL12Host('orcad')
    const evidence = await runL12('R2', host, OPTIONS)
    expect(failed(evidence)).toEqual([])
    expect(evidence.host).toBe('orcad')
  })

  it('R3: an unpushed commit is refused with its push command and reserves nothing', async () => {
    host = new InMemoryL12Host()
    const evidence = await runL12('R3', host, OPTIONS)
    expect(failed(evidence)).toEqual([])
    expect(host.sc.allocated).toBe(0)
    expect(evidence.scratchRefs).toEqual([expect.stringMatching(/^refs\/heads\/l12-unpushed-/)])
  })

  it('R4: a commit Orca Cloud cannot fetch fails, and never reads as waiting_host', async () => {
    host = new InMemoryL12Host()
    const evidence = await runL12('R4', host, OPTIONS)
    expect(failed(evidence)).toEqual([])
    expect(evidence.entries.map((e) => e.step)).toContain('SC GET (failed)')
    expect(evidence.scratchRefs).toEqual([
      expect.stringMatching(/^refs\/heads\/l12-unreachable-/),
      expect.stringMatching(/^refs\/remotes\/origin\/l12-unreachable-/)
    ])
  })

  it('reports a run that does not hold, instead of passing it', async () => {
    host = new InMemoryL12Host()
    // A pushed branch: the start is accepted, so R3's refusal checks fail.
    host.unpushedOverride = 'main'
    const evidence = await runL12('R3', host, OPTIONS)
    expect(evidence.ok).toBe(false)
    expect(failed(evidence).map((c) => c.name)).toEqual(
      expect.arrayContaining(['start refused', 'nothing reserved'])
    )
  })

  it('flags a delegation started under another account', async () => {
    host = new InMemoryL12Host()
    const evidence = await runL12('R4', host, { ...OPTIONS, account: 'org_other' })
    expect(failed(evidence).map((c) => c.name)).toEqual(['started under the configured account'])
  })

  it('keeps no consumer id, credential or home path in the evidence', async () => {
    host = new InMemoryL12Host()
    const evidence = await runL12('R1', host, OPTIONS)
    const text = JSON.stringify(evidence)
    expect(text).not.toMatch(/cdc_[0-9a-f]{32}/)
    expect(text).toContain('"consumer":"h_')
    expect(
      redact({
        authorization: 'Bearer abc.def.ghi',
        url: 'https://x-access-token:ghs_aaaaaaaaaaaaaaaaaaaaaaaa@github.com/a/b.git',
        note: 'token ghp_aaaaaaaaaaaaaaaaaaaaaaaa from someone@example.com in /Users/someone/x',
        request: JSON.stringify({ consumer: 'cdc_0123', prompt: 'p' })
      })
    ).toEqual({
      authorization: '<dropped>',
      url: 'https://<credentials>@github.com/a/b.git',
      note: 'token <github-token> from <email> in /<home>/x',
      request: expect.stringMatching(/^\{"consumer":"h_[0-9a-f]{10}","prompt":"p"\}$/)
    })
  })
})
