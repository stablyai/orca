import { mkdir, mkdtemp, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { buildFolderStatusMap } from '../../../../shared/git/status/git-path-decoration'
import {
  recordHostAutocrlf,
  withWslWindowsCheckoutGitConfig,
  wslWindowsCheckoutKey
} from '../../command-runner/host-routing/wsl-windows-checkout-git-config'
import { CHILD_CHECKOUT_STATUS_ARGS } from './status-porcelain-stream'
import { getChildCheckoutStatus, getStatus } from './status-read'

it('keeps status inside the requested checkout and excludes committed gitlink ranges', async ({
  onTestFinished
}) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-child-status-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const parent = join(root, 'parent')
  const source = join(root, 'source')
  const sub = join(parent, 'sub')
  const git = async (cwd: string, ...args: string[]) => {
    const result = await runProcess({
      program: 'git',
      args: ['-c', 'protocol.file.allow=always', ...args],
      cwd,
      timeoutMs: 10000,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: join(root, 'missing-config'),
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.test',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.test'
      }
    })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout
  }
  for (const repo of [source, parent]) {
    await mkdir(repo)
    await git(repo, 'init', '-q')
    await writeFile(join(repo, 'tracked'), 'base\n')
    await git(repo, 'add', '.')
    await git(repo, 'commit', '-qm', 'base')
  }
  if (process.platform !== 'win32') {
    const cwd = 'C:\\fixture\\child'
    recordHostAutocrlf(wslWindowsCheckoutKey(cwd, 'Fixture'), 'true', 0)
    const route = (args: string[]) =>
      withWslWindowsCheckoutGitConfig(args, cwd, 'Fixture', 'win32', 0)
    const tracked = join(source, 'tracked')
    const replacement = join(source, 'tracked.next')
    const past = new Date('2020-01-01')
    await git(source, 'config', 'core.trustctime', 'false')
    await utimes(tracked, past, past)
    await git(source, 'add', 'tracked')
    await writeFile(replacement, 'edit\n')
    await utimes(replacement, past, past)
    await rename(replacement, tracked)
    expect(await git(source, ...route(['status', '--porcelain=v2']))).toBe('')
    expect(await git(source, ...route(CHILD_CHECKOUT_STATUS_ARGS))).toMatch(/^1 \.M .* tracked/m)
  }
  await git(parent, 'submodule', 'add', source, 'sub')
  await git(parent, 'commit', '-qm', 'record')
  await writeFile(join(sub, 'tracked'), 'ahead\n')
  await git(sub, 'commit', '-qam', 'ahead')
  const read = (child: string) => getChildCheckoutStatus(parent, child)
  expect((await read('sub')).entries).toEqual([])
  const status = await getStatus(parent, { includeLineStats: false })
  expect(buildFolderStatusMap(status.entries).get('sub')).toBe('modified')
  await git(parent, 'config', 'submodule.sub.ignore', 'all')
  await git(sub, 'submodule', 'add', source, 'inner')
  await git(sub, 'commit', '-qm', 'record inner')
  await writeFile(join(parent, '.gitignore'), 'nested/\n')
  await git(parent, 'clone', source, 'nested')
  await git(source, 'worktree', 'add', '--detach', join(parent, 'linked'))
  for (const child of ['nested', 'linked', 'sub/inner']) {
    await writeFile(join(parent, child, 'tracked'), 'edit\n')
    expect((await read(child)).entries).toMatchObject([
      { path: 'tracked', status: 'modified', area: 'unstaged' }
    ])
  }
  expect(buildFolderStatusMap((await read('sub')).entries).get('inner')).toBe('modified')
  await git(parent, 'submodule', 'deinit', '-f', 'sub')
  await expect(read('sub')).rejects.toThrow()
  await symlink(source, join(parent, 'outside'), 'junction')
  for (const path of ['.', '../source', source, 'outside']) {
    await expect(read(path)).rejects.toThrow(/Access denied/)
  }
  await expect(
    getChildCheckoutStatus(parent, 'nested', { signal: AbortSignal.abort() })
  ).rejects.toMatchObject({ name: 'AbortError' })
})
