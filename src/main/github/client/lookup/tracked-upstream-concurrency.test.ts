import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type PendingGit = {
  args: string[]
  cwd: string
  canStart?: () => boolean
  observeGitRuntime?: (runsIn: string) => void
  resolve: (value: { stdout: string; stderr: string }) => void
  reject: (error: Error) => void
}

const h = vi.hoisted(() => {
  const state: {
    pending: PendingGit[]
    signature: string | undefined
    holdSignatures: boolean
    signatureGates: ((value: string | undefined) => void)[]
  } = { pending: [], signature: 'S0', holdSignatures: false, signatureGates: [] }
  return state
})

vi.mock('../../../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: (
    args: string[],
    options: Pick<PendingGit, 'cwd' | 'observeGitRuntime' | 'canStart'>
  ) =>
    new Promise((resolve, reject) => {
      h.pending.push({ args, ...options, resolve, reject })
    })
}))

vi.mock('../../repositories/local-git-config-signature', () => ({
  isNonGitHostDirectory: () => Promise.resolve(false),
  readLocalGitConfigSignature: () =>
    h.holdSignatures
      ? new Promise<string | undefined>((resolve) => h.signatureGates.push(resolve))
      : Promise.resolve(h.signature)
}))

vi.mock('../../../git/remotes/effective-git-config-signature', () => ({
  readGlobalAndSystemGitConfigSignature: () => Promise.resolve(undefined)
}))

import { setLocalGitRuntimeRouter } from '../../../git/command-runner/host-routing/local-git-runtime-route'
import {
  getReviewBranchSource,
  getTrackedUpstreamBranch,
  getUntrackedPushRemoteNames
} from './tracked-upstream-branch'
import {
  getTrackedUpstreamRoute,
  reviewBranchSourceSnapshotStore,
  trackedUpstreamSnapshotCache,
  trackedUpstreamSnapshotGenerations,
  trackedUpstreamSnapshotInFlight
} from './tracked-upstream-cache'

const REPO = '/fixture/repo'
const ORIGIN = 'https://example.invalid/acme/app.git'
const FORK = 'https://example.invalid/fork/app.git'
const REMOTES = [
  `origin\t${ORIGIN} (fetch)`,
  `origin\t${ORIGIN} (push)`,
  `fork\t${FORK} (fetch)`,
  `fork\t${FORK} (push)`
].join('\n')

async function flush(): Promise<void> {
  for (let i = 0; i < 25; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function take(subcommand: string, cwd = REPO): Promise<PendingGit> {
  await flush()
  const index = h.pending.findIndex((call) => call.args[0] === subcommand && call.cwd === cwd)
  if (index === -1) {
    throw new Error(`No pending git ${subcommand} in ${cwd}`)
  }
  return h.pending.splice(index, 1)[0]
}

async function answerRefs(upstream: string, cwd = REPO): Promise<void> {
  ;(await take('for-each-ref', cwd)).resolve({
    stdout: `refs/heads/feature\0${upstream}\n`,
    stderr: ''
  })
}

async function answerResolver(pushDefault?: string, cwd = REPO): Promise<void> {
  const config = pushDefault ? `remote.pushdefault\n${pushDefault}\0` : ''
  ;(await take('config', cwd)).resolve({ stdout: config, stderr: '' })
  ;(await take('remote', cwd)).resolve({ stdout: REMOTES, stderr: '' })
}

async function releaseSignature(
  index: number,
  value: string | undefined,
  afterResume?: () => void
): Promise<void> {
  await flush()
  const gate = h.signatureGates[index]
  if (!gate) {
    throw new Error(`No signature read #${index}`)
  }
  gate(value)
  if (afterResume) {
    queueMicrotask(afterResume)
  }
}

function entryFor(path = REPO) {
  return trackedUpstreamSnapshotCache.get(getTrackedUpstreamRoute(path).cacheKey)
}

function reviewEntryFor(path = REPO) {
  return reviewBranchSourceSnapshotStore.cache.get(getTrackedUpstreamRoute(path).cacheKey)
}

async function publishUpstreamOnly(upstream = 'refs/remotes/origin/feature'): Promise<void> {
  const lookup = getTrackedUpstreamBranch(REPO, 'feature')
  await answerRefs(upstream)
  await lookup
}

const originalPlatform = process.platform

beforeEach(() => {
  h.pending.length = 0
  h.signature = 'S0'
  h.holdSignatures = false
  h.signatureGates.length = 0
  trackedUpstreamSnapshotCache.clear()
  trackedUpstreamSnapshotInFlight.clear()
  trackedUpstreamSnapshotGenerations.clear()
  reviewBranchSourceSnapshotStore.cache.clear()
  reviewBranchSourceSnapshotStore.inFlight.clear()
  reviewBranchSourceSnapshotStore.generations.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  setLocalGitRuntimeRouter(null)
})

describe('tracked upstream snapshot concurrency', () => {
  it('does not let a stale hit delete an entry a newer probe published meanwhile', async () => {
    await publishUpstreamOnly()
    h.signature = 'S1'
    h.holdSignatures = true
    const staleHit = getTrackedUpstreamBranch(REPO, 'feature')
    await flush()
    const forced = getTrackedUpstreamBranch(REPO, 'feature', null, {}, true)
    await releaseSignature(1, 'S1')
    await answerRefs('refs/remotes/fork/fork-feature')
    await releaseSignature(2, 'S1')
    await expect(forced).resolves.toEqual({ remoteName: 'fork', branchName: 'fork-feature' })
    const published = entryFor()
    expect(published?.gitConfigSignature).toBe('S1')

    h.holdSignatures = false
    // The stale hit's signature check (made before the forced publish) now completes: mismatch.
    await releaseSignature(0, 'S1')
    await flush()
    expect(entryFor()).toBe(published)
    await answerRefs('refs/remotes/fork/fork-feature')
    await expect(staleHit).resolves.toEqual({ remoteName: 'fork', branchName: 'fork-feature' })
  })

  it('retries a torn probe once and returns the coherent second read', async () => {
    const lookup = getReviewBranchSource(REPO, 'feature')
    await flush()
    h.signature = 'S1'
    expect(h.pending.some((call) => call.args[0] === 'for-each-ref')).toBe(false)
    await answerResolver('fork')
    expect(reviewEntryFor()).toBeUndefined()
    await answerResolver()
    await expect(lookup).resolves.toMatchObject({ remoteName: 'origin' })
    expect(reviewEntryFor()?.gitConfigSignature).toBe('S1')
    expect(entryFor()).toBeUndefined()
  })

  it('makes a waiter that joined after a config edit re-probe instead of taking the older read', async () => {
    const first = getTrackedUpstreamBranch(REPO, 'feature')
    await flush()
    h.holdSignatures = true
    await answerRefs('refs/remotes/origin/feature')
    // The prober's end-signature read happened before the edit; the waiter arrives after it.
    h.signature = 'S1'
    const waiter = getTrackedUpstreamBranch(REPO, 'feature')
    await flush()
    h.holdSignatures = false
    await releaseSignature(0, 'S0')
    await expect(first).resolves.toEqual({ remoteName: 'origin', branchName: 'feature' })
    await answerRefs('refs/remotes/fork/fork-feature')
    await expect(waiter).resolves.toEqual({ remoteName: 'fork', branchName: 'fork-feature' })
    expect(entryFor()?.gitConfigSignature).toBe('S1')
  })

  it('does not publish a probe whose Git route changed mid-probe, then retries on the new route', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let distro: string | undefined
    setLocalGitRuntimeRouter(() => distro)
    const repo = 'C:\\fixture\\repo'
    const lookup = getTrackedUpstreamBranch(repo, 'feature')
    expect(getTrackedUpstreamRoute(repo).runsIn).toBe('host')
    const first = await take('for-each-ref', repo)
    distro = 'Ubuntu'
    first.observeGitRuntime?.('wsl:ubuntu')
    expect(first.canStart?.()).toBe(false)
    first.reject(new Error('Git runtime changed before spawn'))
    expect(trackedUpstreamSnapshotCache.size).toBe(0)
    await answerRefs('refs/remotes/fork/fork-feature', repo)
    await expect(lookup).resolves.toEqual({ remoteName: 'fork', branchName: 'fork-feature' })
    expect([...trackedUpstreamSnapshotCache.keys()]).toEqual([`wsl:ubuntu\0${repo}`])
    expect(
      trackedUpstreamSnapshotCache.get(`wsl:ubuntu\0${repo}`)?.gitConfigSignature
    ).toBeUndefined()
  })

  it('lets a forced lookup bypass an in-flight probe without the old probe publishing', async () => {
    const older = getTrackedUpstreamBranch(REPO, 'feature')
    await flush()
    const forced = getTrackedUpstreamBranch(REPO, 'feature', null, {}, true)
    await flush()
    expect(h.pending.filter((call) => call.args[0] === 'for-each-ref')).toHaveLength(2)
    const [olderRefs, forcedRefs] = h.pending.splice(0, 2)
    olderRefs.resolve({ stdout: 'refs/heads/feature\0refs/remotes/origin/feature\n', stderr: '' })
    await expect(older).resolves.toEqual({ remoteName: 'origin', branchName: 'feature' })
    expect(entryFor()).toBeUndefined()
    forcedRefs.resolve({
      stdout: 'refs/heads/feature\0refs/remotes/fork/fork-feature\n',
      stderr: ''
    })
    await expect(forced).resolves.toEqual({ remoteName: 'fork', branchName: 'fork-feature' })
    expect(entryFor()?.rawUpstreamsByBranchName?.get('feature')).toBe(
      'refs/remotes/fork/fork-feature'
    )
  })

  it('never lets an unsigned review snapshot override a newer tracked snapshot', async () => {
    h.signature = undefined
    const reviewLookup = getReviewBranchSource(REPO, 'feature')
    await answerResolver()
    await expect(reviewLookup).resolves.toMatchObject({ remoteName: 'origin' })
    expect(reviewEntryFor()?.gitConfigSignature).toBeUndefined()

    const forcedTracked = getTrackedUpstreamBranch(REPO, 'feature', null, {}, true)
    await answerRefs('refs/remotes/origin/feature')
    await expect(forcedTracked).resolves.toEqual({ remoteName: 'origin', branchName: 'feature' })

    await expect(getTrackedUpstreamBranch(REPO, 'feature')).resolves.toEqual({
      remoteName: 'origin',
      branchName: 'feature'
    })
    await expect(getUntrackedPushRemoteNames(REPO, 'feature')).resolves.toEqual([])
    expect(h.pending).toEqual([])
  })
})
