import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  canQueueWorkspaceCleanupCandidate,
  type WorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { wslDistroStoppedMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { persistWorkspaceCleanupScanReply } from './workspace-cleanup-scan-reply'
import {
  persistWorkspaceCleanupScanResult,
  readWorkspaceCleanupScanSnapshot,
  registerWorkspaceCleanupScanSnapshotPruneTombstones
} from './workspace-cleanup-scan-snapshot'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function candidate(repoId: string, worktreeId: string): WorkspaceCleanupCandidate {
  return {
    worktreeId,
    repoId,
    repoName: repoId,
    connectionId: null,
    executionHostId: 'local',
    displayName: worktreeId,
    branch: worktreeId,
    path: `/repos/${worktreeId}`,
    reasons: [],
    blockers: [],
    lastActivityAt: 0,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: 0 },
    fingerprint: worktreeId
  }
}

const refusedWslRepo = {
  repoId: 'wsl-repo',
  repoName: 'wsl-repo',
  executionHostId: 'local' as const,
  message: wslDistroStoppedMessage('Ubuntu', false)
}

async function snapshotDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-cleanup-snapshot-'))
  directories.push(directory)
  await persistWorkspaceCleanupScanResult(
    directory,
    { includeAllWorkspaces: true },
    {
      scannedAt: 1,
      candidates: [candidate('wsl-repo', 'wsl-wt'), candidate('gone-repo', 'gone-wt')],
      errors: []
    }
  )
  return directory
}

it('keeps the last snapshot rows of a repo refused for a stopped WSL distro', async () => {
  const directory = await snapshotDirectory()

  await persistWorkspaceCleanupScanResult(
    directory,
    { includeAllWorkspaces: true },
    { scannedAt: 2, candidates: [], errors: [refusedWslRepo] }
  )

  const snapshot = await readWorkspaceCleanupScanSnapshot(directory)
  expect(snapshot?.candidates.map((row) => row.worktreeId)).toEqual(['wsl-wt'])
})

it('does not keep a refused repo row removed during the scan', async () => {
  const directory = await snapshotDirectory()
  registerWorkspaceCleanupScanSnapshotPruneTombstones(directory, [
    { worktreeId: 'wsl-wt', executionHostId: 'local' }
  ])

  await persistWorkspaceCleanupScanResult(
    directory,
    { includeAllWorkspaces: true },
    { scannedAt: 2, candidates: [], errors: [refusedWslRepo] }
  )

  const snapshot = await readWorkspaceCleanupScanSnapshot(directory)
  expect(snapshot?.candidates).toEqual([])
})

it("answers a scan that refused a repo with that repo's kept rows", async () => {
  const directory = await snapshotDirectory()

  const reply = await persistWorkspaceCleanupScanReply(
    directory,
    { includeAllWorkspaces: true },
    { scannedAt: 2, candidates: [candidate('home-repo', 'home-wt')], errors: [refusedWslRepo] }
  )

  expect(reply.candidates.map((row) => row.worktreeId)).toEqual(['home-wt', 'wsl-wt'])
  expect(reply.errors).toEqual([refusedWslRepo])
})

it("keeps a refused repo's row unremovable, since its Git state is unverified", async () => {
  const directory = await snapshotDirectory()

  const reply = await persistWorkspaceCleanupScanReply(
    directory,
    { includeAllWorkspaces: true },
    { scannedAt: 2, candidates: [candidate('home-repo', 'home-wt')], errors: [refusedWslRepo] }
  )

  const queueable = Object.fromEntries(
    reply.candidates.map((row) => [row.worktreeId, canQueueWorkspaceCleanupCandidate(row)])
  )
  expect(queueable).toEqual({ 'home-wt': true, 'wsl-wt': false })
})
