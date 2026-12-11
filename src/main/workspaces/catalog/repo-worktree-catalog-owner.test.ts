import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  WorktreeAdminProbeResult,
  WorktreeCatalogFlightPlan,
  WorktreeCatalogObservation,
  WorktreeCatalogOutcome,
  WorktreeCatalogRequirement
} from './repo-worktree-catalog-observation'
import {
  invalidateWorktreeCatalogForRepo,
  readWorktreeCatalog
} from './repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from './repo-worktree-catalog-route'

const repo: Repo = {
  id: 'freshness-repo',
  path: '/repos/freshness',
  displayName: 'freshness',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

function controlledScans() {
  const pending: ((outcome: WorktreeCatalogOutcome) => void)[] = []
  const plan = {
    scan: () => new Promise<WorktreeCatalogOutcome>((resolve) => pending.push(resolve))
  }
  const finish = async (path: string, atMs: number) => {
    vi.setSystemTime(atMs)
    pending.shift()!({
      kind: 'rows',
      worktrees: [
        { path, head: 'a', branch: 'refs/heads/main', isBare: false, isMainWorktree: true }
      ]
    })
    await Promise.resolve()
  }
  return { plan, pending, finish }
}

// Each case owns its repo: the fake clock restarts at 0, and an older test's newer rows would mask it.
const repoFor = (id: string): Repo => ({ ...repo, id, path: `/repos/${id}` })

const read = (plan: ReturnType<typeof controlledScans>['plan'], target: Repo = repo) =>
  readWorktreeCatalog(target, 'local:default', { kind: 'desktop', maxAgeMs: 5_000 }, plan)

describe('worktree catalog freshness', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    // An earlier OrcaRuntime in this worker may leave its route resolver installed, which skips the scans.
    setWorktreeCatalogRouteResolver(null)
    invalidateWorktreeCatalogForRepo(repo.id)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('times the freshness window from scan completion, and a mutation still forces a rescan', async () => {
    const scans = controlledScans()
    const first = read(scans.plan)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/freshness/v1', 6_000)
    const published = (await first).observation

    // A 6 s scan is still fresh 4 s after it ends; timed from its start it would already be stale.
    vi.setSystemTime(10_000)
    expect((await read(scans.plan)).observation).toBe(published)
    expect(scans.pending).toHaveLength(0)

    // Past the window from completion, readers share one rescan.
    vi.setSystemTime(12_000)
    const late = read(scans.plan)
    const joined = read(scans.plan)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/freshness/v2', 13_000)
    expect((await late).observation).toBe((await joined).observation)
    expect((await late).observation?.outcome).toMatchObject({
      worktrees: [{ path: '/repos/freshness/v2' }]
    })

    // A mutation overtakes fresh rows: readers wait for a new scan instead of reusing them.
    invalidateWorktreeCatalogForRepo(repo.id)
    const afterMutation = read(scans.plan)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/freshness/v3', 14_000)
    expect((await afterMutation).observation?.outcome).toMatchObject({
      worktrees: [{ path: '/repos/freshness/v3' }]
    })
  })

  it('times failure reuse from scan completion so a timeout does not immediately retry', async () => {
    const target = repoFor('timeout-failure')
    let scans = 0
    const pending: ((outcome: WorktreeCatalogOutcome) => void)[] = []
    const plan = {
      scan: () => {
        scans += 1
        // Resolve any unexpected retry immediately so a regression fails the assertion instead of hanging.
        if (scans > 1) {
          return Promise.resolve<WorktreeCatalogOutcome>({
            kind: 'failed',
            error: new Error('retry')
          })
        }
        return new Promise<WorktreeCatalogOutcome>((resolve) => pending.push(resolve))
      }
    }
    const requirement: WorktreeCatalogRequirement = {
      kind: 'runtime',
      maxAgeMs: 30_000,
      reusesFailure: true
    }

    const first = readWorktreeCatalog(target, 'local:default', requirement, plan)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    // A 30 s timeout ends past maxAgeMs from startedAt, but is still fresh right after completion.
    vi.setSystemTime(30_005)
    pending.shift()!({ kind: 'failed', error: new Error('timed out') })
    const failed = (await first).observation
    expect(failed?.outcome.kind).toBe('failed')

    vi.setSystemTime(30_050)
    const reused = await readWorktreeCatalog(target, 'local:default', requirement, plan)
    expect(reused.observation).toBe(failed)
    expect(scans).toBe(1)
  })

  it('retries a failed scan after its own failure window, sooner than good rows expire', async () => {
    const target = repoFor('failure-window')
    const outcomes: WorktreeCatalogOutcome[] = [
      { kind: 'failed', error: new Error('timed out') },
      { kind: 'rows', worktrees: [] }
    ]
    let scans = 0
    const plan = { scan: () => Promise.resolve(outcomes[scans++] ?? outcomes[1]!) }
    // A giant repo's adaptive TTL reached the 5-minute ceiling; failures retry after 2 minutes.
    const requirement: WorktreeCatalogRequirement = {
      kind: 'runtime',
      maxAgeMs: 300_000,
      failureMaxAgeMs: 120_000,
      reusesFailure: true
    }

    vi.setSystemTime(1_000)
    const failed = (await readWorktreeCatalog(target, 'local:default', requirement, plan))
      .observation
    expect(failed?.outcome.kind).toBe('failed')

    vi.setSystemTime(1_000 + 119_000)
    expect(
      (await readWorktreeCatalog(target, 'local:default', requirement, plan)).observation
    ).toBe(failed)
    expect(scans).toBe(1)

    vi.setSystemTime(1_000 + 121_000)
    const retried = await readWorktreeCatalog(target, 'local:default', requirement, plan)
    expect(scans).toBe(2)
    expect(retried.observation?.outcome.kind).toBe('rows')
  })

  it('never lets completion-timed reuse outlive the verifier ceiling measured from scan start', async () => {
    const scans = controlledScans()
    const target = repoFor('ceiling')
    const first = read(scans.plan, target)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/freshness/v1', 6_000)
    await first

    // Fresh by the window (3 s after completion) but past the ceiling from scan start.
    vi.setSystemTime(9_000)
    const verified = readWorktreeCatalog(
      target,
      'local:default',
      {
        kind: 'runtime',
        maxAgeMs: 5_000,
        verifier: { ceilingMs: 8_000, probe: () => Promise.resolve({ fingerprint: 'fp' }) }
      },
      scans.plan
    )
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/freshness/v2', 10_000)
    expect((await verified).observation?.outcome).toMatchObject({
      worktrees: [{ path: '/repos/freshness/v2' }]
    })
  })

  it('never vouches for rows with a fingerprint that observed a mutation their scan missed', async () => {
    const target = repoFor('probe-order')
    let adminState = 'v1'
    let releaseProbe: () => void = () => {}
    const probeGate = new Promise<void>((resolve) => (releaseProbe = resolve))
    const pending: (() => void)[] = []
    const plan = {
      // Git observes admin state when it runs, not when the flight is created.
      scan: () => {
        const seen = adminState
        return new Promise<WorktreeCatalogOutcome>((resolve) =>
          pending.push(() =>
            resolve({
              kind: 'rows',
              worktrees: [
                {
                  path: seen,
                  head: 'a',
                  branch: 'refs/heads/main',
                  isBare: false,
                  isMainWorktree: true
                }
              ]
            })
          )
        )
      }
    }
    const requirement = {
      kind: 'runtime' as const,
      maxAgeMs: 5_000,
      verifier: {
        ceilingMs: 60_000,
        probe: () => probeGate.then(() => ({ fingerprint: adminState }))
      }
    }

    const first = readWorktreeCatalog(target, 'local:default', requirement, plan)
    // The repo mutates while the pre-scan probe is still reading.
    adminState = 'v2'
    releaseProbe()
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    vi.setSystemTime(1_000)
    pending.shift()!()
    await first

    // Past the window the probe matches the stored fingerprint, so the rows it vouches for must be v2.
    vi.setSystemTime(10_000)
    const reused = await readWorktreeCatalog(target, 'local:default', requirement, plan)
    expect(pending).toHaveLength(0)
    expect(reused.observation?.outcome).toMatchObject({ worktrees: [{ path: 'v2' }] })
  })
})

describe('worktree catalog hygiene recertification', () => {
  type Witness = NonNullable<WorktreeCatalogObservation['witness']>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    setWorktreeCatalogRouteResolver(null)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function hygieneHarness(id: string) {
    const target = repoFor(id)
    const events: string[] = []
    let adminState = 'v1'
    let hygieneDue = false
    let probeResult: () => WorktreeAdminProbeResult = () => ({ fingerprint: adminState })
    let scans = 0
    const plan: WorktreeCatalogFlightPlan = {
      scan: async () => {
        scans += 1
        events.push('scan')
        return {
          kind: 'rows',
          worktrees: [
            {
              path: adminState,
              head: 'a',
              branch: 'refs/heads/main',
              isBare: false,
              isMainWorktree: true
            }
          ]
        }
      },
      captureWitness: (): Witness => {
        const due = hygieneDue
        events.push(`witness:${due}`)
        // A claiming reader marks the pass started as it captures, like the real hygiene plan.
        hygieneDue = false
        return {
          authorizedRootsRevision: 0,
          rootsRevision: 0,
          hygieneDue: due,
          release: () => {
            events.push('release')
            if (due) {
              hygieneDue = true
            }
          }
        }
      },
      observed: () => events.push('observed')
    }
    const requirement: WorktreeCatalogRequirement = {
      kind: 'desktop',
      maxAgeMs: 5_000,
      needsHygieneClaim: () => hygieneDue,
      verifier: {
        ceilingMs: 60_000,
        probe: (options) => {
          events.push(options?.fresh ? 'probe:fresh' : 'probe')
          return Promise.resolve(probeResult())
        }
      }
    }
    return {
      target,
      events,
      plan,
      requirement,
      read: () => readWorktreeCatalog(target, 'local:default', requirement, plan),
      scans: () => scans,
      setAdminState: (state: string) => (adminState = state),
      armHygiene: () => (hygieneDue = true),
      setProbeResult: (result: () => WorktreeAdminProbeResult) => (probeResult = result)
    }
  }

  it('re-arms unchanged rows with a witness captured before a fresh probe instead of rescanning', async () => {
    const h = hygieneHarness('recert-unchanged')
    h.armHygiene()
    const first = (await h.read()).observation!
    expect(h.scans()).toBe(1)
    // The first flight's witness was claimed by a pruning reader.
    first.witness = undefined

    // A prune-input change elsewhere re-arms hygiene for this idle repo past its freshness window.
    vi.setSystemTime(10_000)
    h.armHygiene()
    h.events.length = 0
    const second = (await h.read()).observation!
    expect(second).toBe(first)
    expect(h.scans()).toBe(1)
    expect(h.events).toEqual(['witness:true', 'probe:fresh', 'observed'])
    expect(second.witness?.hygieneDue).toBe(true)
  })

  it('rescans for hygiene unless a fresh probe proves the rows still hold', async () => {
    const unproven: [string, (h: ReturnType<typeof hygieneHarness>) => void][] = [
      ['changed', (h) => h.setAdminState('v2')],
      ['timeout', (h) => h.setProbeResult(() => 'timeout')],
      ['unreadable', (h) => h.setProbeResult(() => ({ fingerprint: null }))],
      [
        'invalidated',
        (h) =>
          h.setProbeResult(() => {
            invalidateWorktreeCatalogForRepo(h.target.id)
            return { fingerprint: 'v1' }
          })
      ]
    ]
    for (const [name, disprove] of unproven) {
      vi.setSystemTime(0)
      const h = hygieneHarness(`recert-${name}`)
      await h.read()
      vi.setSystemTime(10_000)
      h.armHygiene()
      disprove(h)
      const read = await h.read()
      expect(h.scans(), name).toBe(2)
      // The released claim re-armed hygiene, so the rescan's own witness carries the pass.
      expect(read.observation?.witness?.hygieneDue, name).toBe(true)
    }
  })
})
