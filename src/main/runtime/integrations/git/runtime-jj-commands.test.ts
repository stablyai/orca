import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSupportedJjVersion, parseJjVersion } from '#shared/jj/jj-version'
import type { RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeJjCommands } from './runtime-jj-commands'

function target(
  path: string,
  extra: { wslDistro?: string; instanceId?: string } = {}
): RuntimeGitTarget {
  const info = { path, head: '', branch: 'main', isBare: false, isMainWorktree: true }
  return {
    worktree: {
      ...info,
      git: info,
      id: 'wt-1',
      repoId: 'repo-1',
      displayName: 'repo',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...(extra.instanceId ? { instanceId: extra.instanceId } : {})
    },
    executionHostId: 'local',
    ...(extra.wslDistro ? { localGitOptions: { wslDistro: extra.wslDistro } } : {})
  }
}

function commands(resolve: () => Promise<RuntimeGitTarget>): RuntimeJjCommands {
  return new RuntimeJjCommands({
    resolveRuntimeGitTarget: resolve,
    getRuntimeSettings: () => ({}),
    getJjSettings: () => ({ experimentalJujutsu: true })
  })
}

describe('RuntimeJjCommands on WSL checkouts', () => {
  // The paths do not exist: inspecting them would report a failed probe, not an unsupported host.
  it.each([
    ['a registered WSL distro', '/home/dev/missing-repo', 'Ubuntu'],
    ['a WSL UNC path', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\missing-repo', undefined]
  ])('answers unsupported-host for %s without inspecting the checkout', async (_, path, distro) => {
    const jj = commands(async () => target(path, distro ? { wslDistro: distro } : {}))
    const unsupported = { kind: 'unverified', reason: 'unsupported-host' }

    await expect(jj.getRuntimeJjWorkspaceState('id:wt-1')).resolves.toEqual(unsupported)
    await expect(jj.refreshRuntimeJjWorkspace('id:wt-1')).resolves.toEqual(unsupported)
  })
})

function hasSupportedJj(): boolean {
  try {
    const output = execFileSync('jj', ['--version'], { encoding: 'utf8', stdio: 'pipe' })
    const version = parseJjVersion(output)
    return version !== null && isSupportedJjVersion(version)
  } catch {
    return false
  }
}

describe.skipIf(!hasSupportedJj())('RuntimeJjCommands Refresh with real jj', () => {
  let root: string
  let repo: string

  beforeEach(() => {
    const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
    vi.stubEnv('GIT_CONFIG_GLOBAL', nullDevice)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('JJ_CONFIG', nullDevice)
    vi.stubEnv('JJ_USER', 'Orca Test')
    vi.stubEnv('JJ_EMAIL', 'orca@example.com')
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-jj-rpc-')))
    repo = join(root, 'repo')
    mkdirSync(repo)
    execFileSync('jj', ['git', 'init', '--colocate'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.txt'), 'a\n')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  // The first resolution admits the request; later ones are the check just before jj writes.
  it.each<[string, () => Promise<RuntimeGitTarget>]>([
    [
      'removed from Orca',
      async () => {
        throw new Error('workspace not found')
      }
    ],
    ['replaced by another instance', async () => target(repo, { instanceId: 'second' })]
  ])('writes nothing once the workspace is %s', async (_, later) => {
    let resolutions = 0
    const jj = commands(async () =>
      resolutions++ === 0 ? target(repo, { instanceId: 'first' }) : later()
    )

    const operations = (): string[] =>
      readdirSync(join(repo, '.jj', 'repo', 'op_store', 'operations')).sort()
    const before = operations()

    await expect(jj.refreshRuntimeJjWorkspace('id:wt-1')).resolves.toEqual({
      kind: 'target-changed'
    })
    // a.txt is not yet recorded, so a snapshot would have added an operation.
    expect(operations()).toEqual(before)
  })

  it('refreshes a workspace Orca still has', async () => {
    const jj = commands(async () => target(repo, { instanceId: 'first' }))

    await expect(jj.refreshRuntimeJjWorkspace('id:wt-1')).resolves.toMatchObject({
      kind: 'jj',
      read: { status: 'ok' }
    })
  })
})
