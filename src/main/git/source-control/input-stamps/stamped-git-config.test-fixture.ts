import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'

export function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' })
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
  beforeEach(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-config-scope-')))
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) {
        vi.stubEnv(key, undefined)
      }
    }
    vi.stubEnv('HOME', root)
    vi.stubEnv('XDG_CONFIG_HOME', root)
    vi.stubEnv('PROGRAMDATA', process.platform === 'win32' ? root : undefined)
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'none')
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', '1')
    vi.stubEnv('ORCA_GIT_STATUS_NUMSTAT_REUSE', undefined)
    const searchPath = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
    vi.stubEnv('PATH', [root, ...searchPath].join(delimiter))
    await writeFile(join(root, 'global'), '')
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
    await rm(fixture.root, { recursive: true, force: true })
  })

  return () => fixture
}
