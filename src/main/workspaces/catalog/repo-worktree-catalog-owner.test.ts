import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type * as WorktreeScanCache from '../../git/worktrees/catalog/worktree-scan-cache'

const rawScanState = vi.hoisted(() => ({ inFlight: false }))

vi.mock('../../git/worktrees/catalog/worktree-scan-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeScanCache>()
  return {
    ...actual,
    hasInFlightWorktreeScanForRepo: (canonicalRepoPath: string) =>
      rawScanState.inFlight || actual.hasInFlightWorktreeScanForRepo(canonicalRepoPath)
  }
})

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
import { setWorktreeAdminWatchCoverageTokenProvider } from '../../runtime/workspaces/catalog/worktree-scan-admin-budget'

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
    rawScanState.inFlight = false
    setWorktreeAdminWatchCoverageTokenProvider(null)
    vi.useRealTimers()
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

  it('clears watchCoverageToken when a flight joins a pre-existing raw Git scan', async () => {
    const target = repoFor('joined-raw-scan')
    const scans = controlledScans()
    setWorktreeAdminWatchCoverageTokenProvider(() => 7)

    rawScanState.inFlight = true
    const joinedPromise = read(scans.plan, target)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/joined-raw-scan/v1', 1_000)
    const joined = await joinedPromise
    expect(joined.observation?.watchCoverageToken).toBeNull()

    rawScanState.inFlight = false
    invalidateWorktreeCatalogForRepo(target.id)
    const freshPromise = read(scans.plan, target)
    await vi.waitFor(() => expect(scans.pending).toHaveLength(1))
    await scans.finish('/repos/joined-raw-scan/v2', 2_000)
    const fresh = await freshPromise
    expect(fresh.observation?.watchCoverageToken).toBe(7)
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
    rawScanState.inFlight = false
    setWorktreeAdminWatchCoverageTokenProvider(null)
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
