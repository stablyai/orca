import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { stripWindowsPathQuotes } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import * as gitRunner from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { isAbsoluteConfigPath } from './stamped-git-config-environment'

export function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'core.hooksPath=.git/orca-fixture-no-hooks', ...args], {
    cwd,
    windowsHide: true,
    stdio: 'pipe'
  })
}

async function createRepository(root: string, name: string): Promise<string> {
  const repo = join(root, name)
  await mkdir(repo)
  git(repo, 'init', '--quiet', '--template=')
  await writeFile(join(repo, 'file.txt'), 'before\n')
  git(repo, 'add', 'file.txt')
  git(
    repo,
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'user.name=Fixture',
    'commit',
    '--quiet',
    '-m',
    'initial'
  )
  return repo
}

export function settleWrites(): void {
  vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
}

export function stubGitConfigFixtureEnvironment(root: string, globalConfigPath: string): void {
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase().startsWith('GIT_')) {
      vi.stubEnv(key, undefined)
    }
  }
  const windows = process.platform === 'win32'
  vi.stubEnv('HOME', root)
  vi.stubEnv('XDG_CONFIG_HOME', root)
  vi.stubEnv('PROGRAMDATA', windows ? root : undefined)
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfigPath)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_ALLOW_PROTOCOL', 'none')
  vi.stubEnv('NoDefaultCurrentDirectoryInExePath', '1')

  const searchPath = windows ? (process.env.Path ?? process.env.PATH) : process.env.PATH
  const directories = windows
    ? Array.from((searchPath ?? '').matchAll(/(?:^|;)("[^"]*"|[^;"]*)(?=;|$)/g), ([, entry]) =>
        stripWindowsPathQuotes(entry)
      )
    : (searchPath ?? '').split(delimiter)
  const shareablePath = [root, ...directories]
    .filter(
      (entry) =>
        isAbsoluteConfigPath(entry, windows) &&
        (windows ? !/['"]/.test(entry) : !entry.includes(delimiter))
    )
    .map((entry) => (windows && entry.includes(delimiter) ? `"${entry}"` : entry))
    .join(delimiter)
  vi.stubEnv('PATH', shareablePath)
}

export function countConfigListSpawns(): () => number {
  const run = gitRunner.gitExecFileAsync
  let spawns = 0
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    if (args[0] === 'config' && args.includes('--list')) {
      spawns += 1
    }
    return run(args, options)
  })
  return () => spawns
}

type ConfigOutput = { stdout: string; stderr: string }
type FixtureConfigList = (
  args: string[],
  options: GitExecOptions,
  read: () => Promise<ConfigOutput>
) => Promise<ConfigOutput>

export function observeGit(list?: FixtureConfigList) {
  const run = gitRunner.gitExecFileAsync
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    // Injected origins are the only system input in these fixtures.
    const read = () =>
      run(args, { ...options, env: { ...process.env, ...options.env, GIT_CONFIG_NOSYSTEM: '1' } })
    if (list && args[0] === 'config' && args.includes('--list')) {
      return list(args, options, read)
    }
    return read()
  })
}

export function configRecord(
  args: string[],
  scope: string,
  file: string,
  keyValue: string
): string {
  return `${args.includes('--show-scope') ? `${scope}\0` : ''}file:${file}\0${keyValue}\0`
}

export function include(repo: string, file: string): void {
  git(repo, 'config', '--add', 'include.path', file.replaceAll('\\', '/'))
}

export function registerGitConfigFixture() {
  let fixture: { root: string; repoA: string; repoB: string }
  let root: string | undefined
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-config-scope-')))
    const globalConfigPath = join(root, 'global')
    stubGitConfigFixtureEnvironment(root, globalConfigPath)
    vi.stubEnv('ORCA_GIT_STATUS_NUMSTAT_REUSE', undefined)
    await writeFile(globalConfigPath, '')
    fixture = {
      root,
      repoA: await createRepository(root, 'a'),
      repoB: await createRepository(root, 'b')
    }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    settleWrites()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (root) {
      await rm(root, { recursive: true, force: true })
      root = undefined
    }
  })

  return () => fixture
}
