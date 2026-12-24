// A sidebar listing that joins a runtime-started `git worktree list` must explain the failure with
// Git's own error, exactly as when the sidebar started the scan itself.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListingModule from '../../../git/worktrees/catalog/worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { readTranslatedWorktreeGraph, createLocalAdminFingerprintVerifier } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  // Each reader builds its verifier synchronously before it joins or starts the owner's flight.
  createLocalAdminFingerprintVerifier: vi.fn(() => undefined)
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListingModule>()),
  annotateSparseCheckoutStatus: async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
}))
// Fixture paths do not exist; the admin fingerprint would only time out against them.
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier
}))

import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { listDetectedWorktreesForCapturedRepo } from '../../../ipc/worktrees/listing/detected-provider-listing'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const XCODE_LICENSE_STDERR =
  'Agreeing to the Xcode/iOS license requires admin privileges, please run “sudo xcodebuild -license” and then retry this command.'

/** The shape a non-zero `git` exit rejects with: the message carries the command and its stderr. */
function gitExitError(stderr: string): Error {
  return Object.assign(new Error(`Command failed: git worktree list --porcelain -z\n${stderr}`), {
    code: 69,
    stdout: '',
    stderr
  })
}

let nextRepo = 0
function freshRepo(): Repo {
  nextRepo += 1
  return {
    id: `scan-cause-repo-${nextRepo}`,
    path: `/repos/scan-cause-${nextRepo}`,
    displayName: `scan-cause-${nextRepo}`,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
}

function setup(repo: Repo) {
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined)
  })
  const runtime = new OrcaRuntimeService(store)
  let settleGit!: (outcome: GitOutcome) => void
  readTranslatedWorktreeGraph.mockImplementation(
    () =>
      new Promise<GitWorktreeInfo[]>((resolve, reject) => {
        settleGit = (outcome) => ('rows' in outcome ? resolve(outcome.rows) : reject(outcome.error))
      })
  )
  // Readers that miss the flight (none should) settle at once instead of hanging the test.
  const settle = (outcome: GitOutcome): void => {
    settleGit(outcome)
    readTranslatedWorktreeGraph.mockImplementation(async () => {
      if ('rows' in outcome) {
        return outcome.rows
      }
      throw outcome.error
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidebar listing reads repos and worktree meta, which this runtime store fake serves.
  const desktopStore = store as unknown as Store
  return {
    startRuntimeRead: () =>
      runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER).catch(() => undefined),
    startDesktopRead: () => listDetectedWorktreesForCapturedRepo(desktopStore, repo, () => true),
    settleGit: settle
  }
}

type GitOutcome = { rows: GitWorktreeInfo[] } | { error: unknown }

type Order = 'runtime-started' | 'desktop-started'

/** Both readers share one `git worktree list`; returns what the sidebar listing reports. */
async function listWhileGitSettles(
  repo: Repo,
  order: Order,
  outcome: GitOutcome,
  readAgain = false
) {
  const { startRuntimeRead, startDesktopRead, settleGit } = setup(repo)
  let runtimeRead: Promise<unknown>
  let desktopRead: ReturnType<typeof startDesktopRead>
  if (order === 'runtime-started') {
    runtimeRead = startRuntimeRead()
    await vi.waitFor(() => expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1))
    desktopRead = startDesktopRead()
  } else {
    desktopRead = startDesktopRead()
    await vi.waitFor(() => expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1))
    runtimeRead = startRuntimeRead()
  }
  // Git stays pending until the second reader has reached the owner and joined the first one's flight.
  await vi.waitFor(() =>
    expect(createLocalAdminFingerprintVerifier.mock.calls.length).toBeGreaterThanOrEqual(2)
  )
  settleGit(outcome)
  const [desktop] = await Promise.all([desktopRead, runtimeRead])
  // One Git process served both readers, so the sidebar saw the flight the other reader started.
  expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  if (!desktop || 'providerAbortStatus' in desktop) {
    throw new Error('the sidebar listing was superseded or aborted')
  }
  if (readAgain) {
    expect(await startDesktopRead()).toMatchObject({ authoritative: false })
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  }
  return desktop
}

describe('scan failure cause across runtime and desktop catalog readers', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    _resetWorktreeScanCacheForTests()
    readTranslatedWorktreeGraph.mockReset()
    createLocalAdminFingerprintVerifier.mockClear()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
    _resetWorktreeScanCacheForTests()
  })

  it.each<Order>(['runtime-started', 'desktop-started'])(
    'classifies an Xcode license failure from Git stderr (%s)',
    async (order) => {
      const repo = freshRepo()
      const result = await listWhileGitSettles(repo, order, {
        error: gitExitError(XCODE_LICENSE_STDERR)
      })
      expect(result).toMatchObject({
        authoritative: false,
        source: 'metadata-fallback',
        worktrees: [],
        failureKind: 'xcode-license'
      })
      expect(result.unavailableReason).toContain('Agreeing to the Xcode/iOS license')
      // The log names the repo and carries Git's error, not a context-free stand-in.
      const logged = warn.mock.calls.find(([message]) =>
        String(message).includes(`failed to list detected worktrees for repo "${repo.displayName}"`)
      )
      expect(logged?.[1]).toMatchObject({ message: expect.stringContaining(XCODE_LICENSE_STDERR) })
    }
  )

  it.each<Order>(['runtime-started', 'desktop-started'])(
    'reports a Git timeout as a timeout (%s)',
    async (order) => {
      const result = await listWhileGitSettles(freshRepo(), order, {
        error: new GitCommandTimeoutError(30_000)
      })
      expect(result).toMatchObject({
        authoritative: false,
        unavailableReason: 'git timed out.',
        failureKind: 'unknown'
      })
    }
  )

  it('falls back to a repo-named reason when Git rejected without an error', async () => {
    const repo = freshRepo()
    const result = await listWhileGitSettles(repo, 'runtime-started', { error: undefined })
    expect(result).toMatchObject({
      authoritative: false,
      unavailableReason: `worktree list failed for ${repo.path}`,
      failureKind: 'unknown'
    })
  })

  it('reuses the non-authoritative result when the repository may be unmounted', async () => {
    const result = await listWhileGitSettles(
      freshRepo(),
      'runtime-started',
      {
        error: gitExitError('fatal: not a git repository (or any of the parent directories): .git')
      },
      true
    )
    expect(result).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    expect(result.unavailableReason).toContain('not a git repository')
  })
})
