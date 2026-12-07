import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureReadOnlyGitSnapshot,
  compareReadOnlyGitSnapshots,
  parseGitPorcelainV1,
  resolveWorkerReadOnlyGuarantee
} from './worker-readonly-git-snapshot'
import type { WorkerReadOnlyGitBaseline } from '../../../../../shared/orchestration/workers/worker-readonly-contract'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(): string {
  const dir = makeTempDir('orca-readonly-git-')
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(path.join(dir, 'tracked.txt'), 'initial\n', 'utf8')
  writeFileSync(path.join(dir, 'keep.txt'), 'keep\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: dir, stdio: 'ignore' })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('worker-readonly git snapshot comparator', () => {
  it('parses porcelain v1 preserving leading status spaces and renames', () => {
    const entries = parseGitPorcelainV1(
      ' M src/a.ts\n?? new.txt\nR  old.ts -> renamed.ts\n D gone.ts\n'
    )
    expect(entries.get('src/a.ts')).toBe(' M')
    expect(entries.get('new.txt')).toBe('??')
    expect(entries.get('renamed.ts')).toBe('R ')
    expect(entries.get('gone.ts')).toBe(' D')
  })

  it('reports clean for an unchanged tree and violation when HEAD changes', () => {
    const baseline: WorkerReadOnlyGitBaseline = {
      kind: 'git',
      head: 'aaa111',
      porcelain: '',
      diffHash: null,
      sharedWorktree: false
    }
    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: { ...baseline },
        sessionPolicy: 'enforced'
      })
    ).toEqual({
      readonly: true,
      method: 'session_policy_and_git_snapshot',
      gitCheck: 'clean',
      status: 'clean'
    })

    const headChanged = compareReadOnlyGitSnapshots({
      baseline,
      current: { ...baseline, head: 'bbb222' },
      sessionPolicy: 'unavailable'
    })
    expect(headChanged).toEqual({
      readonly: true,
      method: 'git_snapshot_only',
      gitCheck: 'violation',
      status: 'violation',
      readonlyViolation: {
        headChanged: true,
        baselineHead: 'aaa111',
        currentHead: 'bbb222',
        added: [],
        modified: [],
        deleted: []
      }
    })
  })

  it('ignores pre-existing dirty files left untouched and flags edits to dirty files, additions, and deletions', async () => {
    const repo = initGitRepo()
    // Pre-existing dirty file before worker starts.
    writeFileSync(path.join(repo, 'tracked.txt'), 'dirty-before-start\n', 'utf8')

    const baseline = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(baseline.kind).toBe('git')

    // Untouched dirty baseline -> clean!
    const untouchedCurrent = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: untouchedCurrent,
        sessionPolicy: 'enforced'
      }).status
    ).toBe('clean')

    // Worker further edits the already-dirty file, adds a new file, and deletes another tracked file.
    writeFileSync(path.join(repo, 'tracked.txt'), 'dirty-edited-by-worker\n', 'utf8')
    writeFileSync(path.join(repo, 'added.txt'), 'new file\n', 'utf8')
    unlinkSync(path.join(repo, 'keep.txt'))

    const mutatedCurrent = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    const result = compareReadOnlyGitSnapshots({
      baseline,
      current: mutatedCurrent,
      sessionPolicy: 'enforced'
    })
    expect(result).toEqual({
      readonly: true,
      method: 'session_policy_and_git_snapshot',
      gitCheck: 'violation',
      status: 'violation',
      readonlyViolation: {
        headChanged: false,
        baselineHead: baseline.kind === 'git' ? baseline.head : null,
        currentHead: mutatedCurrent.kind === 'git' ? mutatedCurrent.head : null,
        added: ['added.txt'],
        modified: ['tracked.txt'],
        deleted: ['keep.txt']
      }
    })
  })

  it('marks shared worktrees as shared_worktree_unverified without false positives', async () => {
    const repo = initGitRepo()
    const baseline = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: true })
    expect(baseline).toMatchObject({ kind: 'git', sharedWorktree: true })

    // Even if coordinator modifies a file in the shared worktree, Layer 2 skips git comparison.
    writeFileSync(path.join(repo, 'coord-edit.txt'), 'from coordinator\n', 'utf8')
    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: null,
        sessionPolicy: 'enforced'
      })
    ).toMatchObject({
      readonly: true,
      method: 'session_policy_only',
      gitCheck: 'shared_worktree_unverified',
      status: 'shared_worktree_unverified'
    })
    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: null,
        sessionPolicy: 'unavailable'
      })
    ).toMatchObject({
      readonly: true,
      method: 'shared_worktree_unverified',
      gitCheck: 'shared_worktree_unverified',
      status: 'shared_worktree_unverified'
    })
  })

  it('handles non-git folder workspaces for both enforced and degraded sessions', async () => {
    const folder = makeTempDir('orca-readonly-folder-')
    const baseline = await captureReadOnlyGitSnapshot(folder, { sharedWorktree: false })
    expect(baseline).toEqual({ kind: 'non-git' })

    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: null,
        sessionPolicy: 'enforced'
      })
    ).toMatchObject({
      readonly: true,
      method: 'session_policy_only',
      gitCheck: 'non_git',
      status: 'session_policy_only'
    })
    expect(
      compareReadOnlyGitSnapshots({
        baseline,
        current: null,
        sessionPolicy: 'unavailable'
      })
    ).toMatchObject({
      readonly: true,
      method: 'unavailable',
      gitCheck: 'non_git',
      status: 'unavailable'
    })
  })

  it('resolves guarantee levels and explicit degradation warnings', () => {
    const dedicatedGit: WorkerReadOnlyGitBaseline = {
      kind: 'git',
      head: 'abc',
      porcelain: '',
      diffHash: null,
      sharedWorktree: false
    }
    const sharedGit: WorkerReadOnlyGitBaseline = { ...dedicatedGit, sharedWorktree: true }

    expect(
      resolveWorkerReadOnlyGuarantee({
        mode: 'structured',
        agent: 'claude',
        reusesTerminal: false,
        baseline: dedicatedGit
      })
    ).toEqual({
      enabled: true,
      enforcement: 'session_policy_and_git_snapshot',
      sessionPolicy: 'enforced',
      gitSnapshot: 'enabled'
    })

    expect(
      resolveWorkerReadOnlyGuarantee({
        mode: 'structured',
        agent: 'codex',
        reusesTerminal: false,
        baseline: { kind: 'non-git' }
      })
    ).toEqual({
      enabled: true,
      enforcement: 'session_policy_only',
      sessionPolicy: 'enforced',
      gitSnapshot: 'non_git'
    })

    const terminalDegraded = resolveWorkerReadOnlyGuarantee({
      mode: 'terminal',
      agent: 'claude',
      reusesTerminal: false,
      baseline: dedicatedGit
    })
    expect(terminalDegraded.enforcement).toBe('git_snapshot_only')
    expect(terminalDegraded.warning).toContain('git_snapshot_only')

    const acpDegraded = resolveWorkerReadOnlyGuarantee({
      mode: 'structured',
      agent: 'opencode',
      reusesTerminal: false,
      baseline: sharedGit
    })
    expect(acpDegraded.enforcement).toBe('shared_worktree_unverified')
    expect(acpDegraded.warning).toContain('shared_worktree_unverified')

    const nonGitTerminal = resolveWorkerReadOnlyGuarantee({
      mode: 'terminal',
      agent: 'codex',
      reusesTerminal: false,
      baseline: { kind: 'non-git' }
    })
    expect(nonGitTerminal.enforcement).toBe('unavailable')
    expect(nonGitTerminal.warning).toContain('unavailable')
  })
})
