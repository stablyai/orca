// Real Git, and real jj where a supported version is installed, verify that classification fails
// closed and never snapshots, merges operation heads or adds jj operations.
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSupportedJjVersion, parseJjVersion } from '../../shared/jj/jj-version'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  classifyCheckoutVcs as classifyCheckoutVcsWith,
  jjDirectoryPresence
} from './jj-checkout-classifier'
import type { JjExecFile } from './jj-exec-file'

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null'
// Applied to the test process too, so the classifier's own jj and Git runs are isolated like setup.
const ISOLATED_TOOL_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Orca Test',
  GIT_AUTHOR_EMAIL: 'orca@example.com',
  GIT_COMMITTER_NAME: 'Orca Test',
  GIT_COMMITTER_EMAIL: 'orca@example.com',
  GIT_CONFIG_GLOBAL: NULL_DEVICE,
  GIT_CONFIG_NOSYSTEM: '1',
  JJ_CONFIG: NULL_DEVICE,
  JJ_USER: 'Orca Test',
  JJ_EMAIL: 'orca@example.com'
}

const INHERITED_GIT_OVERRIDES = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_PARAMETERS'
]

function toolOutput(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      cwd: tmpdir(),
      encoding: 'utf8',
      timeout: 10_000,
      stdio: 'pipe'
    })
  } catch {
    return null
  }
}

// jj creates the linked worktree with `git worktree add --orphan`, which needs Git 2.42.
function hasSupportedJjAndGit(): boolean {
  const jj = parseJjVersion(toolOutput('jj', ['--version']) ?? '')
  const git = /^git version (\d+)\.(\d+)/.exec(toolOutput('git', ['--version']) ?? '')
  const gitIsNewEnough =
    git !== null && (Number(git[1]) > 2 || (Number(git[1]) === 2 && Number(git[2]) >= 42))
  return jj !== null && isSupportedJjVersion(jj) && gitIsNewEnough
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 30_000 })
}

function initGitRepo(path: string): void {
  mkdirSync(path, { recursive: true })
  run('git', ['init', '-q', '-b', 'main'], path)
  writeFileSync(join(path, 'a.txt'), 'a\n')
  run('git', ['add', 'a.txt'], path)
  run('git', ['commit', '-q', '-m', 'initial'], path)
}

function operationLogState(repoPath: string): string {
  const opHeads = readdirSync(join(repoPath, '.jj', 'repo', 'op_heads', 'heads')).sort()
  const operations = readdirSync(join(repoPath, '.jj', 'repo', 'op_store', 'operations')).sort()
  return JSON.stringify({ opHeads, operations })
}

function classifyCheckoutVcs(
  path: string,
  options: Omit<Parameters<typeof classifyCheckoutVcsWith>[1], 'gitExec'> = {}
): ReturnType<typeof classifyCheckoutVcsWith> {
  return classifyCheckoutVcsWith(path, { ...options, gitExec: gitExecFileAsync })
}

const execMustNotRun: JjExecFile = async () => {
  throw new Error('jj must not be spawned for this checkout')
}

let root: string
let main: string

beforeEach(() => {
  for (const key of INHERITED_GIT_OVERRIDES) {
    vi.stubEnv(key, undefined)
  }
  for (const [key, value] of Object.entries(ISOLATED_TOOL_ENV)) {
    vi.stubEnv(key, value)
  }
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-jj-classify-')))
  main = join(root, 'main')
  initGitRepo(main)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('classifyCheckoutVcs markers', () => {
  it('classifies a checkout with no .jj directory as Git without spawning jj', async () => {
    expect(await classifyCheckoutVcs(main, { exec: execMustNotRun })).toEqual({
      kind: 'native-git'
    })
    writeFileSync(join(main, '.jj'), 'a file, which jj does not treat as a workspace\n')
    expect(await classifyCheckoutVcs(main, { exec: execMustNotRun })).toEqual({
      kind: 'native-git'
    })
  })

  it.skipIf(process.platform === 'win32')(
    'does not grant Git when a .jj marker exists but cannot be followed',
    async () => {
      symlinkSync(join(root, 'no-such-target'), join(main, '.jj'))
      expect(await classifyCheckoutVcs(main, { exec: execMustNotRun })).toMatchObject({
        kind: 'unresolved',
        reason: 'probe-failed'
      })
    }
  )

  it('does not grant Git for a root that is missing or not a directory', async () => {
    for (const path of [join(root, 'missing'), join(main, 'a.txt'), 'relative/checkout']) {
      expect(await classifyCheckoutVcs(path, { exec: execMustNotRun })).toMatchObject({
        kind: 'unresolved',
        reason: 'probe-failed'
      })
    }
  })

  it('leaves a .jj directory with no Git checkout beside it unresolved', async () => {
    const pure = join(root, 'pure')
    mkdirSync(join(pure, '.jj'), { recursive: true })
    expect(await classifyCheckoutVcs(pure, { exec: execMustNotRun })).toEqual({
      kind: 'unresolved',
      reason: 'not-colocated'
    })
  })

  it('does not run jj for a jj checkout whose commands run in WSL', async () => {
    mkdirSync(join(main, '.jj'))
    expect(await classifyCheckoutVcs(main, { exec: execMustNotRun, wslDistro: 'Ubuntu' })).toEqual({
      kind: 'unresolved',
      reason: 'unsupported-host'
    })
  })

  it('reports a .jj directory as present, and an unreadable marker as unknown, for deletion guards', async () => {
    expect(await jjDirectoryPresence(main)).toBe('absent')
    expect(await jjDirectoryPresence(join(root, 'missing'))).toBe('absent')
    mkdirSync(join(main, '.jj'))
    expect(await jjDirectoryPresence(main)).toBe('present')
    if (process.platform !== 'win32') {
      const other = join(root, 'dangling')
      mkdirSync(other)
      symlinkSync(join(root, 'no-such-target'), join(other, '.jj'))
      expect(await jjDirectoryPresence(other)).toBe('unknown')
    }
  })

  it('does not grant Git or jj once cancelled', async () => {
    expect(
      await classifyCheckoutVcs(main, { exec: execMustNotRun, signal: AbortSignal.abort() })
    ).toMatchObject({ kind: 'unresolved', reason: 'probe-failed' })
  })
})

describe.skipIf(!hasSupportedJjAndGit())('classifyCheckoutVcs with real jj', () => {
  let secondary: string

  beforeEach(() => {
    run('jj', ['git', 'init', '--colocate'], main)
    secondary = join(root, 'ws two')
    run('jj', ['workspace', 'add', secondary, '--name', 'ws-two', '-r', 'main', '--colocate'], main)
  })

  it('verifies primary and secondary workspaces without adding jj operations', async () => {
    writeFileSync(join(main, 'dirty.txt'), 'unsnapshotted\n')
    writeFileSync(join(secondary, 'dirty.txt'), 'unsnapshotted\n')
    const before = operationLogState(main)

    expect(await classifyCheckoutVcs(main)).toMatchObject({
      kind: 'verified-jj',
      workspaceName: 'default',
      isPrimaryWorkspace: true
    })
    expect(await classifyCheckoutVcs(secondary)).toMatchObject({
      kind: 'verified-jj',
      workspaceName: 'ws-two',
      isPrimaryWorkspace: false
    })
    expect(operationLogState(main)).toBe(before)
  })

  it('keeps a plain Git worktree of a jj repo on Git', async () => {
    const gitWorktree = join(root, 'git-worktree')
    run('git', ['worktree', 'add', '-q', '-b', 'side', gitWorktree, 'main'], main)
    expect(await classifyCheckoutVcs(gitWorktree, { exec: execMustNotRun })).toEqual({
      kind: 'native-git'
    })
  })

  it('leaves independent operation heads unresolved and unmerged', async () => {
    const head = readdirSync(join(main, '.jj', 'repo', 'op_heads', 'heads'))[0]
    run('jj', ['--at-op', head, 'describe', '-m', 'one'], main)
    run('jj', ['--at-op', head, 'describe', '-m', 'two'], main)
    const before = operationLogState(main)
    expect(JSON.parse(before).opHeads).toHaveLength(2)

    expect(await classifyCheckoutVcs(main)).toMatchObject({
      kind: 'unresolved',
      reason: 'operation-diverged'
    })
    expect(operationLogState(main)).toBe(before)
  })

  it('rejects jj metadata that names a different workspace of the same store', async () => {
    rmSync(join(secondary, '.jj', 'working_copy'), { recursive: true })
    cpSync(join(main, '.jj', 'working_copy'), join(secondary, '.jj', 'working_copy'), {
      recursive: true
    })
    expect(await classifyCheckoutVcs(secondary)).toEqual({
      kind: 'unresolved',
      reason: 'workspace-not-registered'
    })
  })

  it('rejects a workspace whose .git names a different Git store', async () => {
    const other = join(root, 'other')
    initGitRepo(other)
    writeFileSync(join(secondary, '.git'), `gitdir: ${join(other, '.git')}\n`)
    expect(await classifyCheckoutVcs(secondary)).toEqual({
      kind: 'unresolved',
      reason: 'git-store-mismatch'
    })
  })

  it('does not let Git find the store by walking up from a workspace with no Git checkout', async () => {
    const nested = join(main, 'nested')
    run('jj', ['workspace', 'add', nested, '--name', 'nested', '-r', 'main', '--no-colocate'], main)
    mkdirSync(join(nested, '.git'))
    expect(await classifyCheckoutVcs(nested)).toMatchObject({ kind: 'unresolved' })
  })

  it('compares against the Git store .git names, not one chosen by the environment', async () => {
    const other = join(root, 'other')
    initGitRepo(other)
    vi.stubEnv('GIT_DIR', join(other, '.git'))
    vi.stubEnv('GIT_COMMON_DIR', join(other, '.git'))
    expect(await classifyCheckoutVcs(main)).toMatchObject({ kind: 'verified-jj' })
  })
})
