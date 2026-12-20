import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { wslDistroStoppedMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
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

it('keeps the last snapshot rows of a repo refused for a stopped WSL distro', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-cleanup-snapshot-'))
  directories.push(directory)
  const args = { includeAllWorkspaces: true }
  await persistWorkspaceCleanupScanResult(directory, args, {
    scannedAt: 1,
    candidates: [candidate('wsl-repo', 'wsl-wt'), candidate('gone-repo', 'gone-wt')],
    errors: []
  })

  await persistWorkspaceCleanupScanResult(directory, args, {
    scannedAt: 2,
    candidates: [],
    errors: [
      {
        repoId: 'wsl-repo',
        repoName: 'wsl-repo',
        executionHostId: 'local',
        message: wslDistroStoppedMessage('Ubuntu', false)
      }
    ]
  })

  const snapshot = await readWorkspaceCleanupScanSnapshot(directory)
  expect(snapshot?.candidates.map((row) => row.worktreeId)).toEqual(['wsl-wt'])
})
