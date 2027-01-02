import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  canQueueWorkspaceCleanupCandidate,
  type WorkspaceCleanupCandidate
} from '#shared/workspace-cleanup/workspace-cleanup'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { persistWorkspaceCleanupScanReply } from './workspace-cleanup-scan-reply'
import {
  persistWorkspaceCleanupScanResult,
  readWorkspaceCleanupScanSnapshot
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

it('names the distro only while WSL says it is not running', async () => {
  const directory = await snapshotDirectory()
  const distroAfter = async (message: string) => {
    const { candidates } = await persistWorkspaceCleanupScanReply(
      directory,
      { includeAllWorkspaces: true },
      { scannedAt: 2, candidates: [], errors: [{ ...refusedWslRepo, message }] }
    )
    return candidates.map((row) => row.git.stoppedWslDistro)
  }
  expect(await distroAfter(refusedWslRepo.message)).toEqual(['Ubuntu'])
  expect(await distroAfter(wslDistroUnverifiableMessage('Ubuntu'))).toEqual([undefined])
})

it('reads a saved v1.4.330 cleanup snapshot whose candidates carry checkoutId', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-cleanup-v330-'))
  directories.push(directory)
  await writeFile(
    join(directory, 'orca-workspace-cleanup-scan.json'),
    JSON.stringify({
      version: 3,
      argsFingerprint: `classifier:${WORKSPACE_CLEANUP_CLASSIFIER_VERSION}|includeAllWorkspaces`,
      result: {
        scannedAt: 10,
        candidates: [
          { ...candidate('repo', 'wt'), checkoutId: 'wt@123456', gitLocksChecked: true }
        ],
        errors: []
      }
    })
  )
  const loaded = await readWorkspaceCleanupScanSnapshot(directory)
  expect(loaded?.candidates.map((row) => row.worktreeId)).toEqual(['wt'])
})
