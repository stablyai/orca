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
  readWorktreeCatalog,
  retireObsoleteWorktreeCatalogs
} from './repo-worktree-catalog-owner'
import { forgetLocalWorktreeScanGeneration } from './local-worktree-scan-generation'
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

  it('answers outdated rows only from a scan started after they were marked', async () => {
    const target = repoFor('outdated')
    const scans = controlledScans()
    const first = read(scans.plan, target)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/outdated/v1', 1_000)
    const { observation } = await first

    // This scan starts before the mark, so it may have missed what the mark reports.
    vi.setSystemTime(7_000)
    const early = read(scans.plan, target)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    observation!.outdatedAt = 7_500
    vi.setSystemTime(7_500)
    const requirement: WorktreeCatalogRequirement = {
      kind: 'runtime',
      maxAgeMs: 30_000,
      overtakenFlights: 2
    }
    const later = readWorktreeCatalog(target, 'local:default', requirement, scans.plan)
    await scans.finish('/repos/outdated/v2', 8_000)
    await early
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/outdated/v3', 9_000)
    expect(await later).toMatchObject({
      superseded: false,
      observation: { outcome: { worktrees: [{ path: '/repos/outdated/v3' }] } }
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

  it('reuses listings on a verifier timeout without renewing confirmed Git evidence', async () => {
    const h = hygieneHarness('timeout-confirmation')
    const first = (await h.read()).observation
    vi.setSystemTime(6_000)
    await h.read()
    expect(first?.confirmedAt).toBe(6_000)

    h.setProbeResult(() => 'timeout')
    vi.setSystemTime(12_000)
    expect((await h.read()).observation).toBe(first)
    h.setProbeResult(() => ({ fingerprint: 'changed' }))
    vi.setSystemTime(13_000)
    expect((await h.read()).observation).toBe(first)
    expect(first?.confirmedAt).toBe(6_000)
    vi.setSystemTime(18_000)
    expect((await h.read()).observation).not.toBe(first)
  })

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

describe('worktree catalog trailing flight cooldown and unavailable-root reuse', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    setWorktreeCatalogRouteResolver(null)
  })
  afterEach(() => {
    vi.useRealTimers()
    setWorktreeCatalogRouteResolver(null)
  })

  it('spaces trailing flights by clamp(duration, 1s, 5s), shares them across joiners, and absorbs mid-wait invalidations without extending the wait', async () => {
    const target = repoFor('cooldown-shared')
    let scans = 0
    let state = 'v1'
    const pending: { seen: string; resolve: (outcome: WorktreeCatalogOutcome) => void }[] = []
    const plan: WorktreeCatalogFlightPlan = {
      scan: () => {
        scans += 1
        const seen = state
        return new Promise((resolve) => {
          pending.push({ seen, resolve })
        })
      }
    }
    const finishNext = async (atMs: number) => {
      vi.setSystemTime(atMs)
      const next = pending.shift()!
      next.resolve({
        kind: 'rows',
        worktrees: [
          {
            path: `/repos/cooldown-shared/${next.seen}`,
            head: 'a',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      })
      await Promise.resolve()
    }

    const first = read(plan, target)
    expect(scans).toBe(1)
    // Overtake the first flight mid-scan so the trailing flight is subject to cooldown.
    vi.setSystemTime(1_000)
    state = 'v2'
    invalidateWorktreeCatalogForRepo(target.id)
    await finishNext(2_500)
    expect((await first).superseded).toBe(true)

    // Cooldown is clamp(2500, 1000, 5000) = 2500ms; joiners share the one delayed trailing flight.
    const joinerA = read(plan, target)
    const joinerB = read(plan, target)

    // Mid-wait invalidation joins the same delayed flight without extending the timer.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(scans).toBe(1)
    state = 'v3'
    invalidateWorktreeCatalogForRepo(target.id)
    const joinerC = read(plan, target)

    await vi.advanceTimersByTimeAsync(999)
    expect(scans).toBe(1)

    // Timer fires at exactly +2500ms from first completion and captures v3 (post-mid-wait invalidation).
    await vi.advanceTimersByTimeAsync(1)
    expect(scans).toBe(2)

    await finishNext(7_500)
    const [resA, resB, resC] = await Promise.all([joinerA, joinerB, joinerC])
    expect(resA.superseded).toBe(false)
    expect(resB.superseded).toBe(false)
    expect(resC.superseded).toBe(false)
    expect(resA.observation).toBe(resB.observation)
    expect(resB.observation).toBe(resC.observation)
    expect(resA.observation?.outcome).toMatchObject({
      worktrees: [{ path: '/repos/cooldown-shared/v3' }]
    })
  })

  it('caps cooldown at 5s and resolves waiters as superseded on route retirement or repo forget without starting Git', async () => {
    const retiredTarget = repoFor('cooldown-retire')
    let retiredScans = 0
    const retiredPending: ((outcome: WorktreeCatalogOutcome) => void)[] = []
    const slowPlan = (
      inc: () => void,
      queue: ((outcome: WorktreeCatalogOutcome) => void)[]
    ): WorktreeCatalogFlightPlan => ({
      scan: () => {
        inc()
        return new Promise((resolve) => {
          queue.push(resolve)
        })
      }
    })
    const finishRow = async (
      queue: ((outcome: WorktreeCatalogOutcome) => void)[],
      atMs: number
    ) => {
      vi.setSystemTime(atMs)
      queue.shift()!({
        kind: 'rows',
        worktrees: [
          {
            path: '/repos/slow/v1',
            head: 'a',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      })
      await Promise.resolve()
    }

    let routeLive = true
    setWorktreeCatalogRouteResolver((repoId) =>
      repoId === retiredTarget.id
        ? routeLive
          ? { repoPath: retiredTarget.path, runtimeKey: 'local:default' }
          : null
        : { repoPath: `/repos/${repoId}`, runtimeKey: 'local:default' }
    )

    const initial = read(
      slowPlan(() => {
        retiredScans += 1
      }, retiredPending),
      retiredTarget
    )
    // Overtake mid-scan so the trailing flight enters the 5s-capped cooldown.
    vi.setSystemTime(1_000)
    invalidateWorktreeCatalogForRepo(retiredTarget.id)
    await finishRow(retiredPending, 12_000)
    const firstObs = (await initial).observation
    expect(retiredScans).toBe(1)

    // 12s overtaken scan clamps cooldown to 5s; retiring the route mid-wait ends it immediately with last rows.
    const waitingRetire = read(
      slowPlan(() => {
        retiredScans += 1
      }, retiredPending),
      retiredTarget
    )
    await vi.advanceTimersByTimeAsync(1_000)
    expect(retiredScans).toBe(1)
    routeLive = false
    retireObsoleteWorktreeCatalogs()
    const retiredRead = await waitingRetire
    expect(retiredRead).toEqual({ observation: firstObs, superseded: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(retiredScans).toBe(1)

    // Forgetting a repo mid-wait also ends the cooldown immediately without starting Git.
    const forgottenTarget = repoFor('cooldown-forget')
    let forgottenScans = 0
    const forgottenPending: ((outcome: WorktreeCatalogOutcome) => void)[] = []
    const forgetInitial = read(
      slowPlan(() => {
        forgottenScans += 1
      }, forgottenPending),
      forgottenTarget
    )
    vi.setSystemTime(24_000)
    invalidateWorktreeCatalogForRepo(forgottenTarget.id)
    await finishRow(forgottenPending, 35_000)
    const forgottenFirstObs = (await forgetInitial).observation
    expect(forgottenScans).toBe(1)

    const waitingForget = read(
      slowPlan(() => {
        forgottenScans += 1
      }, forgottenPending),
      forgottenTarget
    )
    await vi.advanceTimersByTimeAsync(1_000)
    forgetLocalWorktreeScanGeneration(forgottenTarget.id)
    const forgottenRead = await waitingForget
    expect(forgottenRead).toEqual({ observation: forgottenFirstObs, superseded: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(forgottenScans).toBe(1)
  })

  it('reuses unavailable-root failures for desktop readers across the runtime backoff window, backs off consecutively, does not reuse transient errors, and retries on explicit invalidation', async () => {
    const plainFolder = repoFor('plain-non-git')
    let plainScans = 0
    const nonGitError = Object.assign(
      new Error('fatal: not a git repository (or any of the parent directories): .git'),
      { code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }
    )
    const plainPlan: WorktreeCatalogFlightPlan = {
      scan: async () => {
        plainScans += 1
        return { kind: 'failed', error: nonGitError }
      }
    }

    const first = await read(plainPlan, plainFolder)
    expect(first.observation?.outcome.kind).toBe('failed')
    expect(plainScans).toBe(1)

    // Past desktop maxAgeMs (5s), still within 60s unavailable-root backoff: reused without scanning.
    vi.setSystemTime(30_000)
    expect((await read(plainPlan, plainFolder)).observation).toBe(first.observation)
    expect(plainScans).toBe(1)

    vi.setSystemTime(59_000)
    expect((await read(plainPlan, plainFolder)).observation).toBe(first.observation)
    expect(plainScans).toBe(1)

    // Past 60s: retries once, fails again, and backs off to 120s.
    vi.setSystemTime(61_000)
    const second = await read(plainPlan, plainFolder)
    expect(plainScans).toBe(2)

    vi.setSystemTime(61_000 + 119_000)
    expect((await read(plainPlan, plainFolder)).observation).toBe(second.observation)
    expect(plainScans).toBe(2)

    // Explicit invalidation bypasses backoff immediately (after 1s cooldown).
    invalidateWorktreeCatalogForRepo(plainFolder.id)
    await read(plainPlan, plainFolder)
    expect(plainScans).toBe(3)

    // Transient failures are NOT reused by desktop readers (reusesFailure is unset).
    const transientTarget = repoFor('transient-desktop')
    let transientScans = 0
    const transientPlan: WorktreeCatalogFlightPlan = {
      scan: async () => {
        transientScans += 1
        return { kind: 'failed', error: new Error('git timed out') }
      }
    }
    await read(transientPlan, transientTarget)
    expect(transientScans).toBe(1)
    vi.setSystemTime(Date.now() + 2_000)
    await read(transientPlan, transientTarget)
    expect(transientScans).toBe(2)
  })
})
