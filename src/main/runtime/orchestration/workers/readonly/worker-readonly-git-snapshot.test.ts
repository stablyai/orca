import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureReadOnlyGitSnapshot,
  captureWorktreeReadOnlyBaseline,
  compareReadOnlyGitSnapshots,
  parseGitPorcelainV1,
  parseWorkerReadOnlyBaseline,
  parseWorkerReadOnlyStartOptions,
  resolveWorkerReadOnlyGuarantee,
  verifyWorktreeReadOnlyOnDone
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
      status: 'clean',
      gitIgnoredExcluded: true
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
      gitIgnoredExcluded: true,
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
      gitIgnoredExcluded: true,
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
      gitSnapshot: 'enabled',
      gitIgnoredExcluded: true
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

  it('handles staged renames, index-only dirty edits, subdirectories, tab filenames, mode changes, branch switches, nested repos, and large/many untracked files', async () => {
    const repo = initGitRepo()
    mkdirSync(path.join(repo, 'packages', 'app'), { recursive: true })
    writeFileSync(path.join(repo, 'packages', 'app', 'base.txt'), 'v1\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'add subdir'], { cwd: repo, stdio: 'ignore' })

    // Staged rename: destination added, source deleted.
    const cleanBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    execFileSync('git', ['mv', 'tracked.txt', 'renamed.txt'], { cwd: repo, stdio: 'ignore' })
    const renamedCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: cleanBase,
        current: renamedCurr,
        sessionPolicy: 'enforced'
      }).readonlyViolation
    ).toMatchObject({ added: ['renamed.txt'], modified: [], deleted: ['tracked.txt'] })
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo, stdio: 'ignore' })

    // Index-only edit implicates only the file whose index blob changed, never an unrelated dirty file.
    writeFileSync(path.join(repo, 'keep.txt'), 'preexisting dirty\n', 'utf8')
    writeFileSync(path.join(repo, 'tracked.txt'), 'index 1\n', 'utf8')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(path.join(repo, 'tracked.txt'), 'working\n', 'utf8')
    const indexBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(path.join(repo, 'tracked.txt'), 'index 2\n', 'utf8')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(path.join(repo, 'tracked.txt'), 'working\n', 'utf8')
    const indexCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: indexBase,
        current: indexCurr,
        sessionPolicy: 'enforced'
      }).readonlyViolation
    ).toMatchObject({ added: [], modified: ['tracked.txt'], deleted: [] })
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo, stdio: 'ignore' })

    // Subdirectory folder workspace resolves paths relative to --show-toplevel.
    const subDir = path.join(repo, 'packages', 'app')
    writeFileSync(path.join(subDir, 'scratch.txt'), 'before\n', 'utf8')
    const subBase = await captureReadOnlyGitSnapshot(subDir, { sharedWorktree: false })
    writeFileSync(path.join(subDir, 'scratch.txt'), 'after\n', 'utf8')
    const subCurr = await captureReadOnlyGitSnapshot(subDir, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: subBase,
        current: subCurr,
        sessionPolicy: 'unavailable'
      }).status
    ).toBe('violation')

    // >1 MiB rewrite, branch switch at same commit, nested repo, and >200 untracked files.
    const bigFile = path.join(repo, 'big.txt')
    writeFileSync(bigFile, 'before\n', 'utf8')
    const bigBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(bigFile, 'X'.repeat(1_048_577), 'utf8')
    const bigGrown = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: bigBase,
        current: bigGrown,
        sessionPolicy: 'unavailable'
      }).status
    ).toBe('violation')

    execFileSync('git', ['checkout', '-b', 'same-commit-branch'], { cwd: repo, stdio: 'ignore' })
    const branchCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: bigGrown,
        current: branchCurr,
        sessionPolicy: 'unavailable'
      }).readonlyViolation?.headChanged
    ).toBe(true)

    const nested = path.join(repo, 'nested-repo')
    mkdirSync(nested, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: nested, stdio: 'ignore' })
    writeFileSync(path.join(nested, 'inner.txt'), 'v1\n', 'utf8')
    const nestedBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(path.join(nested, 'inner.txt'), 'v2\n', 'utf8')
    const nestedCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: nestedBase,
        current: nestedCurr,
        sessionPolicy: 'unavailable'
      }).status
    ).toBe('violation')

    for (let i = 0; i < 205; i += 1) {
      writeFileSync(path.join(repo, `many_${i}.txt`), 'orig\n', 'utf8')
    }
    const manyBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(path.join(repo, 'many_0.txt'), 'mutated\n', 'utf8')
    const manyCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: manyBase,
        current: manyCurr,
        sessionPolicy: 'unavailable'
      }).status
    ).toBe('violation')

    expect([...parseGitPorcelainV1('R  foo -> bar.txt -> renamed.txt\n').entries()]).toEqual([
      ['renamed.txt', 'R ']
    ])
  })

  it('classifies remote SSH worktrees as remote-host instead of non-git folders', async () => {
    const baseline = await captureWorktreeReadOnlyBaseline(
      {
        showManagedTerminalWorkspace: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot target lookup reads only path and hostId.
          ({ path: '/srv/repo', hostId: 'ssh:box' }) as never
      },
      'repo::/srv/repo',
      false
    )
    expect(baseline).toEqual({ kind: 'remote-host', hostId: 'ssh:box' })
    const receipt = resolveWorkerReadOnlyGuarantee({
      mode: 'terminal',
      agent: 'claude',
      reusesTerminal: false,
      baseline
    })
    expect(receipt.gitSnapshot).toBe('remote_host_unverified')
    expect(receipt.warning).toContain('remote host')
    expect(receipt.warning).not.toContain('no Git repository')
    expect(
      compareReadOnlyGitSnapshots({ baseline, current: null, sessionPolicy: 'unavailable' })
    ).toMatchObject({
      readonly: true,
      gitCheck: 'remote_host_unverified',
      status: 'unavailable'
    })
  })

  it('handles >10 MiB tracked diffs, >500 untracked boundary additions, git rm --cached, staged-add deletions, and same-branch commits in nested repos', async () => {
    const repo = initGitRepo()

    // R2-F1: >10 MiB tracked diff never overflows maxBuffer or misclassifies repo as non-git.
    const cleanBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(path.join(repo, 'tracked.txt'), 'x'.repeat(11 * 1024 * 1024), 'utf8')
    const bigCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(bigCurr.kind).toBe('git')
    expect(
      compareReadOnlyGitSnapshots({
        baseline: cleanBase,
        current: bigCurr,
        sessionPolicy: 'unavailable'
      })
    ).toMatchObject({
      status: 'violation',
      readonlyViolation: { modified: ['tracked.txt'] }
    })
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo, stdio: 'ignore' })

    // R2-F6 (a): git rm --cached preserves staged deletion and diffHash.
    const rmBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    execFileSync('git', ['rm', '--cached', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    const rmCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(rmCurr.kind === 'git' ? rmCurr.diffHash : null).toBeTruthy()
    expect(
      compareReadOnlyGitSnapshots({
        baseline: rmBase,
        current: rmCurr,
        sessionPolicy: 'unavailable'
      }).readonlyViolation
    ).toMatchObject({ added: [], modified: [], deleted: ['tracked.txt'] })
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo, stdio: 'ignore' })

    // R2-F6 (b): deleting a pre-existing staged addition reports deleted, not modified.
    writeFileSync(path.join(repo, 'draft.txt'), 'draft\n', 'utf8')
    execFileSync('git', ['add', 'draft.txt'], { cwd: repo, stdio: 'ignore' })
    const stagedAddBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    execFileSync('git', ['rm', '-f', 'draft.txt'], { cwd: repo, stdio: 'ignore' })
    const stagedAddCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: stagedAddBase,
        current: stagedAddCurr,
        sessionPolicy: 'unavailable'
      }).readonlyViolation
    ).toMatchObject({ added: [], modified: [], deleted: ['draft.txt'] })

    // R2-F10: same-branch commit inside an untracked nested git repo is detected.
    const nested = path.join(repo, 'nested')
    mkdirSync(nested, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: nested, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: nested,
      stdio: 'ignore'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: nested, stdio: 'ignore' })
    writeFileSync(path.join(nested, 'app.txt'), 'v1\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: nested, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'nested init'], { cwd: nested, stdio: 'ignore' })
    writeFileSync(path.join(nested, 'app.txt'), 'v2\n', 'utf8')
    const nestedBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    execFileSync('git', ['commit', '-am', 'same-branch commit'], { cwd: nested, stdio: 'ignore' })
    const nestedCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: nestedBase,
        current: nestedCurr,
        sessionPolicy: 'unavailable'
      })
    ).toMatchObject({
      status: 'violation',
      readonlyViolation: { modified: ['nested/'] }
    })

    // R2-F3: adding a file that sorts first among >500 untracked files never blames an untouched file.
    for (let i = 0; i < 501; i += 1) {
      writeFileSync(path.join(repo, `f${String(i).padStart(4, '0')}.txt`), 'orig\n', 'utf8')
    }
    const manyBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    writeFileSync(path.join(repo, '0000-new.txt'), 'added\n', 'utf8')
    const manyCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: manyBase,
        current: manyCurr,
        sessionPolicy: 'unavailable'
      }).readonlyViolation
    ).toMatchObject({ added: ['0000-new.txt'], modified: [], deleted: [] })
  })

  it.skipIf(process.platform === 'win32')(
    'detects edits and executable mode changes on POSIX tab filenames',
    async () => {
      const repo = initGitRepo()
      const tabFile = path.join(repo, 'a\tb.txt')
      writeFileSync(tabFile, 'before\n', 'utf8')
      const base = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
      writeFileSync(tabFile, 'after\n', 'utf8')
      const edited = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
      expect(
        compareReadOnlyGitSnapshots({
          baseline: base,
          current: edited,
          sessionPolicy: 'unavailable'
        }).readonlyViolation
      ).toMatchObject({ modified: ['a\tb.txt'] })

      chmodSync(tabFile, 0o755)
      const chmodded = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
      expect(
        compareReadOnlyGitSnapshots({
          baseline: edited,
          current: chmodded,
          sessionPolicy: 'unavailable'
        }).status
      ).toBe('violation')
    }
  )

  it('handles diff.relative=true, __proto__ filenames, gitIgnoredExcluded metadata, unknown sessionPolicy fallback, truncated nested dirs, 64 MiB byte budget, and post-capture sibling overlap', async () => {
    const repo = initGitRepo()
    mkdirSync(path.join(repo, 'packages', 'app'), { recursive: true })
    writeFileSync(path.join(repo, 'packages', 'app', 'base.txt'), 'v1\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'add subdir'], { cwd: repo, stdio: 'ignore' })

    // Major #5: diff.relative=true in a subdirectory still attributes index-only edits with repo-root keys.
    execFileSync('git', ['config', 'diff.relative', 'true'], { cwd: repo, stdio: 'ignore' })
    const subDir = path.join(repo, 'packages', 'app')
    writeFileSync(path.join(subDir, 'base.txt'), 'index-1\n', 'utf8')
    execFileSync('git', ['add', 'base.txt'], { cwd: subDir, stdio: 'ignore' })
    writeFileSync(path.join(subDir, 'base.txt'), 'working\n', 'utf8')
    const relBase = await captureReadOnlyGitSnapshot(subDir, { sharedWorktree: false })
    writeFileSync(path.join(subDir, 'base.txt'), 'index-2\n', 'utf8')
    execFileSync('git', ['add', 'base.txt'], { cwd: subDir, stdio: 'ignore' })
    writeFileSync(path.join(subDir, 'base.txt'), 'working\n', 'utf8')
    const relCurr = await captureReadOnlyGitSnapshot(subDir, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: relBase,
        current: relCurr,
        sessionPolicy: 'enforced'
      })
    ).toMatchObject({
      status: 'violation',
      gitIgnoredExcluded: true,
      readonlyViolation: { modified: ['packages/app/base.txt'] }
    })
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo, stdio: 'ignore' })

    // Major #7: gitIgnoredExcluded is explicit on both start receipt and clean/violation verification.
    const cleanBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      resolveWorkerReadOnlyGuarantee({
        mode: 'structured',
        agent: 'claude',
        reusesTerminal: false,
        baseline: cleanBase
      }).gitIgnoredExcluded
    ).toBe(true)
    expect(
      compareReadOnlyGitSnapshots({
        baseline: cleanBase,
        current: cleanBase,
        sessionPolicy: 'enforced'
      }).gitIgnoredExcluded
    ).toBe(true)

    // Minor #9: unknown future readonlySessionPolicy value does not drop readonly: true.
    const parsedUnknownPolicy = parseWorkerReadOnlyStartOptions(
      JSON.stringify({
        readonly: true,
        readonlySessionPolicy: 'future_strict_mode',
        readonlyBaseline: cleanBase
      })
    )
    expect(parsedUnknownPolicy.readonly).toBe(true)
    expect(parsedUnknownPolicy.sessionPolicy).toBe('unavailable')
    expect(parsedUnknownPolicy.baseline).toEqual(cleanBase)

    // Minor #15: untracked file named `__proto__` survives JSON/Zod round-trip and detects edits.
    writeFileSync(path.join(repo, '__proto__'), 'v1\n', 'utf8')
    const protoBaseRaw = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    const protoBase = parseWorkerReadOnlyBaseline(JSON.parse(JSON.stringify(protoBaseRaw)))
    writeFileSync(path.join(repo, '__proto__'), 'v2\n', 'utf8')
    const protoCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: protoBase,
        current: protoCurr,
        sessionPolicy: 'unavailable'
      }).readonlyViolation
    ).toMatchObject({ modified: ['__proto__'] })
    rmSync(path.join(repo, '__proto__'))

    // Minor #13: truncated nested directory walk reports `unavailable` instead of `clean` when prefix matches.
    let deepDir = path.join(repo, 'deep-nested')
    for (let i = 0; i < 22; i += 1) {
      deepDir = path.join(deepDir, `d${i}`)
    }
    mkdirSync(deepDir, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], {
      cwd: path.join(repo, 'deep-nested'),
      stdio: 'ignore'
    })
    writeFileSync(path.join(deepDir, 'leaf.txt'), 'v1\n', 'utf8')
    const truncBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    const truncCurr = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(
      compareReadOnlyGitSnapshots({
        baseline: truncBase,
        current: truncCurr,
        sessionPolicy: 'unavailable'
      })
    ).toMatchObject({ gitCheck: 'unavailable', status: 'unavailable' })
    rmSync(path.join(repo, 'deep-nested'), { recursive: true, force: true })

    // Minor #14: total dirty byte budget (>64 MiB) falls back uniformly to `stat:` without reading >64 MiB.
    const payload = Buffer.alloc(14 * 1024 * 1024, 0x61)
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(path.join(repo, `bulk_${i}.bin`), payload)
    }
    const bulkBase = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
    expect(bulkBase.kind).toBe('git')
    if (bulkBase.kind === 'git') {
      expect(bulkBase.dirtyFileHashes?.['bulk_0.bin']).toMatch(/^stat:/)
    }
    for (let i = 0; i < 5; i += 1) {
      rmSync(path.join(repo, `bulk_${i}.bin`))
    }

    // Minor #12: sibling arriving during async git capture produces shared_worktree_unverified.
    const postCaptureShared = await verifyWorktreeReadOnlyOnDone({
      runtime: {
        showManagedTerminalWorkspace: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot lookup reads only path and hostId.
          ({ path: repo, hostId: 'local' }) as never
      },
      worktreeId: 'wt-1',
      baseline: cleanBase,
      sessionPolicy: 'enforced',
      sharedAtDone: false,
      isSharedAfterCapture: () => true
    })
    expect(postCaptureShared).toMatchObject({
      gitCheck: 'shared_worktree_unverified',
      status: 'shared_worktree_unverified'
    })
  })
})
