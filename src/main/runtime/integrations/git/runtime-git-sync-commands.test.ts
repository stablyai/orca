import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RuntimeGitCommandHost } from './runtime-git-command-target'
import { RuntimeGitSyncCommands } from './runtime-git-sync-commands'

installRealWorkerThreadChildProcesses()

const savedEnv = { ...process.env }

beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  process.env.GIT_CONFIG_NOSYSTEM = '1'
})

afterAll(() => {
  process.env = savedEnv
})

describe('pulling over local ignored files', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  }

  type Setup = {
    pullRebase?: boolean
    rawConfig?: string
    fetchRefspec?: string
    localTag?: string
    localCommit?: boolean
    upstreamTracks?: string[]
    upstreamSymlinks?: string[]
    upstreamSubmodules?: string[]
    baseTracks?: string[]
    localRemoves?: string[]
    localFiles?: Record<string, string>
    localSymlinks?: string[]
  }

  // The upstream commit is fetched already, as Orca's background fetch leaves it.
  // `main` ignores *.env; the remote later force-adds local.env, which git still lets a branch track.
  function createClone(setup: Setup): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pull-ignored-')))
    tempPaths.push(root)
    const remote = join(root, 'remote.git')
    const other = join(root, 'other')
    const repoPath = join(root, 'repo')
    git(root, 'init', '-q', '--bare', '-b', 'main', remote)
    for (const path of [repoPath, other]) {
      git(root, 'clone', '-q', remote, path)
      git(path, 'config', 'user.email', 'dev@example.test')
      git(path, 'config', 'user.name', 'Dev')
      git(path, 'config', 'commit.gpgSign', 'false')
    }
    writeFileSync(join(other, '.gitignore'), '*.env\n')
    writeFileSync(join(other, 'a.txt'), 'base\n')
    for (const name of setup.baseTracks ?? []) {
      writeFileSync(join(other, name), 'BASE=1\n')
    }
    git(other, 'add', '-f', '.')
    git(other, 'commit', '-q', '-m', 'base')
    git(other, 'push', '-q', '-u', 'origin', 'main')
    git(repoPath, 'pull', '-q', 'origin', 'main')
    git(repoPath, 'branch', '-q', '-u', 'origin/main')
    if (setup.pullRebase !== undefined) {
      git(repoPath, 'config', 'pull.rebase', String(setup.pullRebase))
    }
    if (setup.rawConfig) {
      appendFileSync(join(repoPath, '.git', 'config'), setup.rawConfig)
    }
    if (setup.fetchRefspec) {
      git(repoPath, 'config', '--replace-all', 'remote.origin.fetch', setup.fetchRefspec)
    }
    if (setup.localTag) {
      git(repoPath, 'tag', setup.localTag)
    }
    if (setup.localCommit) {
      writeFileSync(join(repoPath, 'own.txt'), 'mine\n')
      git(repoPath, 'add', 'own.txt')
      for (const name of setup.localRemoves ?? []) {
        git(repoPath, 'rm', '-q', name)
      }
      git(repoPath, 'commit', '-q', '-m', 'own')
    }
    if (setup.upstreamTracks || setup.upstreamSymlinks || setup.upstreamSubmodules) {
      const tracked = [
        ...(setup.upstreamTracks ?? []),
        ...(setup.upstreamSymlinks ?? []),
        ...(setup.upstreamSubmodules ?? [])
      ]
      for (const name of setup.upstreamTracks ?? []) {
        mkdirSync(dirname(join(other, name)), { recursive: true })
        writeFileSync(join(other, name), 'SHARED=1\n')
        git(other, 'add', '-f', name)
      }
      for (const name of setup.upstreamSymlinks ?? []) {
        rmSync(join(other, name), { force: true })
        symlinkSync('a.txt', join(other, name))
        git(other, 'add', '-f', name)
      }
      for (const name of setup.upstreamSubmodules ?? []) {
        const commit = git(other, 'rev-parse', 'HEAD').trim()
        git(other, 'update-index', '--add', '--cacheinfo', `160000,${commit},${name}`)
      }
      git(other, 'commit', '-q', '-m', `track ${tracked.join(' ')}`)
      git(other, 'push', '-q', 'origin', 'main')
      git(repoPath, 'fetch', '-q')
    }
    for (const [name, content] of Object.entries(setup.localFiles ?? {})) {
      mkdirSync(dirname(join(repoPath, name)), { recursive: true })
      writeFileSync(join(repoPath, name), content)
    }
    for (const name of setup.localSymlinks ?? []) {
      mkdirSync(join(root, 'linked'), { recursive: true })
      symlinkSync(join(root, 'linked'), join(repoPath, name))
    }
    return repoPath
  }

  function commandsFor(repoPath: string): RuntimeGitSyncCommands {
    const info: GitWorktreeInfo = {
      path: repoPath,
      head: git(repoPath, 'rev-parse', 'HEAD').trim(),
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
    const host: RuntimeGitCommandHost = {
      resolveRuntimeGitTarget: async () => ({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        worktree: {
          ...info,
          id: `repo-1::${repoPath}`,
          repoId: 'repo-1',
          git: info,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      }),
      getRuntimeSettings: () => ({})
    }
    return new RuntimeGitSyncCommands(host)
  }

  type Row = {
    name: string
    setup: Setup
    action: 'pull' | 'fastForward'
    pushTarget?: GitPushTarget
    refusal: string | null
    headSubject: RegExp
    file: [string, string]
  }

  const MINE = 'MY_SECRET=keep-me\n'

  const symlinkRows: Row[] =
    process.platform === 'win32'
      ? []
      : [
          {
            name: 'refuses a merge pull that turns the file the local branch deleted into a symlink',
            setup: {
              pullRebase: false,
              baseTracks: ['local.env'],
              localCommit: true,
              localRemoves: ['local.env'],
              upstreamSymlinks: ['local.env'],
              localFiles: { 'local.env': MINE }
            },
            action: 'pull',
            refusal: 'local.env',
            headSubject: /^own$/,
            file: ['local.env', MINE]
          },
          {
            name: 'refuses a pull that crosses an ignored local symlink, and keeps the other ignored file',
            setup: {
              upstreamTracks: ['linked.env/file', 'local.env'],
              localFiles: { 'local.env': MINE },
              localSymlinks: ['linked.env']
            },
            action: 'pull',
            refusal: 'local.env and 1 more',
            headSubject: /^base$/,
            file: ['local.env', MINE]
          }
        ]

  it.each<Row>([
    {
      name: 'refuses a fast-forward pull that would replace an ignored file, and keeps the file',
      setup: {
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^base$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a merge pull that would replace an ignored file',
      setup: {
        pullRebase: false,
        localCommit: true,
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a rebase pull that would replace an ignored file',
      setup: {
        pullRebase: true,
        localCommit: true,
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses Fast-forward that would replace an ignored file',
      setup: {
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'fastForward',
      refusal: 'local.env',
      headSubject: /^base$/,
      file: ['local.env', MINE]
    },
    {
      name: 'names the first file and the count when several ignored files are in the way',
      setup: {
        upstreamTracks: ['a.env', 'sub/b.env'],
        localFiles: { 'a.env': MINE, 'sub/b.env': MINE }
      },
      action: 'pull',
      refusal: 'a.env and 1 more',
      headSubject: /^base$/,
      file: ['sub/b.env', MINE]
    },
    {
      name: 'refuses a pull from an explicit remote branch that would replace an ignored file',
      setup: {
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      pushTarget: { remoteName: 'origin', branchName: 'main' },
      refusal: 'local.env',
      headSubject: /^base$/,
      file: ['local.env', MINE]
    },
    {
      name: 'pulls from an explicit remote branch when nothing local is in the way',
      setup: { upstreamTracks: ['local.env'] },
      action: 'pull',
      pushTarget: { remoteName: 'origin', branchName: 'main' },
      refusal: null,
      headSubject: /^track local\.env$/,
      file: ['local.env', 'SHARED=1\n']
    },
    {
      name: 'merges when only the local branch deleted a tracked file that is now an ignored file',
      setup: {
        pullRebase: false,
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: null,
      headSubject: /^Merge /,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a rebase pull that would replay over a locally deleted file kept as an ignored file',
      setup: {
        pullRebase: true,
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a merge pull that would add a file where the local branch deleted it and upstream changed it',
      setup: {
        pullRebase: false,
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a pull whose incoming path sits under an ignored local file',
      setup: {
        upstreamTracks: ['secrets.env/token.txt'],
        localFiles: { 'secrets.env': MINE }
      },
      action: 'pull',
      refusal: 'secrets.env',
      headSubject: /^base$/,
      file: ['secrets.env', MINE]
    },
    {
      name: 'refuses a rebase pull when a valueless rebase entry means true',
      setup: {
        rawConfig: '[pull]\n\trebase\n',
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a rebase pull when a valueless branch rebase entry overrides pull.rebase=false',
      setup: {
        rawConfig: '[pull]\n\trebase = false\n[branch "main"]\n\trebase\n',
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    {
      name: 'merges when an empty rebase entry means false',
      setup: {
        rawConfig: '[pull]\n\trebase =\n',
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: null,
      headSubject: /^Merge /,
      file: ['local.env', MINE]
    },
    {
      name: 'refuses a pull when a tracked file is named HEAD',
      setup: {
        baseTracks: ['HEAD'],
        upstreamTracks: ['local.env'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^base$/,
      file: ['local.env', MINE]
    },
    ...symlinkRows,
    {
      name: 'refuses a pull whose incoming file sits where an ignored file lives in a folder',
      setup: {
        upstreamTracks: ['config'],
        localFiles: { 'config/local.env': MINE }
      },
      action: 'pull',
      refusal: 'config/local.env',
      headSubject: /^base$/,
      file: ['config/local.env', MINE]
    },
    {
      name: 'pulls a submodule into a folder that holds an ignored file',
      setup: {
        upstreamSubmodules: ['config'],
        localFiles: { 'config/local.env': MINE }
      },
      action: 'pull',
      refusal: null,
      headSubject: /^track config$/,
      file: ['config/local.env', MINE]
    },
    {
      name: 'refuses a pull whose incoming submodule would replace an ignored file',
      setup: {
        upstreamSubmodules: ['config.env'],
        localFiles: { 'config.env': MINE }
      },
      action: 'pull',
      refusal: 'config.env',
      headSubject: /^base$/,
      file: ['config.env', MINE]
    },
    {
      name: 'refuses a pull whose incoming submodule is hidden by diff.ignoreSubmodules=all',
      setup: {
        rawConfig: '[diff]\n\tignoreSubmodules = all\n',
        upstreamSubmodules: ['config.env'],
        localFiles: { 'config.env': MINE }
      },
      action: 'pull',
      refusal: 'config.env',
      headSubject: /^base$/,
      file: ['config.env', MINE]
    },
    {
      name: 'refuses a merge pull whose incoming submodule is hidden by diff.ignoreSubmodules=all',
      setup: {
        rawConfig: '[diff]\n\tignoreSubmodules = all\n',
        pullRebase: false,
        localCommit: true,
        upstreamSubmodules: ['config.env'],
        localFiles: { 'config.env': MINE }
      },
      action: 'pull',
      refusal: 'config.env',
      headSubject: /^own$/,
      file: ['config.env', MINE]
    },
    {
      name: 'refuses a rebase pull that would drop the file the local branch deleted when a tag is named main',
      setup: {
        rawConfig: '[branch "main"]\n\trebase = true\n',
        localTag: 'main',
        baseTracks: ['local.env'],
        localCommit: true,
        localRemoves: ['local.env'],
        upstreamTracks: ['shared.txt'],
        localFiles: { 'local.env': MINE }
      },
      action: 'pull',
      refusal: 'local.env',
      headSubject: /^own$/,
      file: ['local.env', MINE]
    },
    ...['+refs/heads/main:refs/remotes/origin/custom', '+refs/heads/*:refs/remotes/custom/*'].map(
      (fetchRefspec): Row => ({
        name: `refuses a pull from a named branch fetched with ${fetchRefspec}`,
        setup: {
          fetchRefspec,
          upstreamTracks: ['local.env'],
          localFiles: { 'local.env': MINE }
        },
        action: 'pull',
        pushTarget: { remoteName: 'origin', branchName: 'main' },
        refusal: 'local.env',
        headSubject: /^base$/,
        file: ['local.env', MINE]
      })
    ),
    {
      name: 'pulls a path under a local ignored folder',
      setup: {
        upstreamTracks: ['secrets.env/token.txt'],
        localFiles: { 'secrets.env/cache.log': 'CACHE=1\n' }
      },
      action: 'pull',
      refusal: null,
      headSubject: /^track secrets\.env\/token\.txt$/,
      file: ['secrets.env/cache.log', 'CACHE=1\n']
    },
    {
      name: 'pulls a file that nothing local is in the way of',
      setup: { upstreamTracks: ['local.env'] },
      action: 'pull',
      refusal: null,
      headSubject: /^track local\.env$/,
      file: ['local.env', 'SHARED=1\n']
    },
    {
      name: 'leaves an ignored file the upstream does not track alone',
      setup: {
        upstreamTracks: ['local.env'],
        localFiles: { 'cache.env': 'CACHE=1\n' }
      },
      action: 'pull',
      refusal: null,
      headSubject: /^track local\.env$/,
      file: ['cache.env', 'CACHE=1\n']
    },
    {
      name: 'still rebases onto the upstream with pull.rebase=true',
      setup: {
        pullRebase: true,
        localCommit: true,
        upstreamTracks: ['shared.txt']
      },
      action: 'pull',
      refusal: null,
      headSubject: /^own$/,
      file: ['shared.txt', 'SHARED=1\n']
    },
    {
      name: 'still merges the upstream with pull.rebase=false',
      setup: {
        pullRebase: false,
        localCommit: true,
        upstreamTracks: ['shared.txt']
      },
      action: 'pull',
      refusal: null,
      headSubject: /^Merge /,
      file: ['shared.txt', 'SHARED=1\n']
    }
  ])('$name', async ({ setup, action, pushTarget, refusal, headSubject, file }) => {
    const repoPath = createClone(setup)
    const commands = commandsFor(repoPath)
    const selector = `repo-1::${repoPath}`

    const syncing =
      action === 'pull'
        ? commands.pullRuntimeGit(selector, pushTarget)
        : commands.fastForwardRuntimeGit(selector, pushTarget)

    await (refusal
      ? expect(syncing).rejects.toThrow(refusal)
      : expect(syncing).resolves.toEqual({ ok: true }))
    expect(git(repoPath, 'log', '-1', '--format=%s').trim()).toMatch(headSubject)
    expect(readFileSync(join(repoPath, file[0]), 'utf8')).toBe(file[1])
  })
})
