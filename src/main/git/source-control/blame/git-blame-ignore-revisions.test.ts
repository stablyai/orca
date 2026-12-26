import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import * as stampedGitConfig from '../input-stamps/stamped-git-config'
import { getBlame } from './git-blame-read'

installRealWorkerThreadChildProcesses()

let root: string
let repo: string
let firstFormat: string
let secondFormat: string
const git = (cwd: string, args: string[]) => gitExecFileAsync(args, { cwd })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-blame-ignore-revisions-'))
  repo = join(root, 'repo')
  await mkdir(join(repo, 'src'), { recursive: true })
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  await git(repo, ['init', '-q'])
  const commit = async (author: string, content: string): Promise<string> => {
    await writeFile(join(repo, 'code.js'), content)
    await writeFile(join(repo, 'src', 'code.js'), content)
    await git(repo, ['add', '.'])
    await git(repo, [
      '-c',
      `user.name=${author}`,
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/hooks',
      'commit',
      '-qm',
      author
    ])
    return (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim()
  }
  await commit('Original', 'const number=1;\nconst other=2;\n')
  firstFormat = await commit('Formatter One', 'const number = 1;\nconst other = 2;\n')
  secondFormat = await commit('Formatter Two', 'const number  =  1;\nconst other  =  2;\n')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (root) {
    await removeTree(root)
  }
})

it('refreshes attribution when ignore files or their configuration change at the same HEAD', async () => {
  const before = await getBlame(repo, 'src/code.js')
  expect(before).toMatchObject({ kind: 'ready', commits: [{ author: 'Formatter Two' }] })
  if (before.kind !== 'ready') {
    throw new Error('Expected a committed blame baseline')
  }
  expect(await getBlame(repo, 'src/code.js', {}, before.headOid)).toEqual({ kind: 'unchanged' })

  await writeFile(join(repo, 'ignore-first'), `${firstFormat}\n`)
  await writeFile(join(repo, 'ignore-second'), `${secondFormat}\n`)
  await git(repo, ['config', '--add', 'blame.ignoreRevsFile', 'ignore-first'])
  await git(repo, ['config', '--add', 'blame.ignoreRevsFile', 'ignore-second'])
  const ignored = await getBlame(repo, 'src/code.js', {}, before.headOid)
  expect(ignored).toMatchObject({ kind: 'ready', commits: [{ author: 'Original' }] })
  if (ignored.kind !== 'ready') {
    throw new Error('Expected the changed blame baseline')
  }
  expect(ignored.headOid).not.toBe(before.headOid)

  await writeFile(join(repo, 'ignore-second'), '# Keep the most recent formatting commit.\n')
  expect(await getBlame(repo, 'src/code.js', {}, ignored.headOid)).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Formatter Two' }]
  })
  await writeFile(join(repo, 'ignore-second'), `${firstFormat}\n${secondFormat}\n`)
  await git(repo, ['config', '--add', 'blame.ignoreRevsFile', ''])
  await git(repo, ['config', '--add', 'blame.ignoreRevsFile', 'ignore-second'])
  expect(await getBlame(repo, 'src/code.js')).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Original' }]
  })
  await git(repo, ['config', '--unset-all', 'blame.ignoreRevsFile'])
  expect(await getBlame(repo, 'src/code.js', {}, ignored.headOid)).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Formatter Two' }]
  })
})

it('does not share attribution between worktrees with different ignore settings', async () => {
  const other = join(root, 'other')
  await git(repo, ['worktree', 'add', '--detach', '-q', other, 'HEAD'])
  await git(repo, ['config', 'extensions.worktreeConfig', 'true'])
  await writeFile(join(repo, 'ignore-revisions'), `${firstFormat}\n${secondFormat}\n`)
  await git(repo, ['config', '--worktree', 'blame.ignoreRevsFile', 'ignore-revisions'])
  expect(await getBlame(repo, 'code.js')).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Original' }]
  })
  expect(await getBlame(other, 'code.js')).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Formatter Two' }]
  })
})

it('reuses blame by commit, still ignoring revisions, where the host cannot see the config (WSL)', async () => {
  vi.spyOn(stampedGitConfig, 'readStampedGitConfig').mockResolvedValue(null)
  await writeFile(join(repo, 'ignore-revisions'), `${firstFormat}\n${secondFormat}\n`)
  await git(repo, ['config', 'blame.ignoreRevsFile', 'ignore-revisions'])
  const blame = await getBlame(repo, 'code.js')
  expect(blame).toMatchObject({ kind: 'ready', commits: [{ author: 'Original' }] })
  if (blame.kind !== 'ready') {
    throw new Error('Expected a committed blame baseline')
  }
  expect(await getBlame(repo, 'code.js', {}, blame.headOid)).toEqual({ kind: 'unchanged' })
  expect(await getBlame(repo, 'code.js')).toBe(blame)
})

it('refreshes blame after a shallow clone fetches past its boundary', async () => {
  const appendHistoryCommit = async (author: string, content: string) => {
    await writeFile(join(repo, 'shallow-history.js'), content)
    await git(repo, ['add', 'shallow-history.js'])
    await git(repo, [
      '-c',
      `user.name=${author}`,
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/hooks',
      'commit',
      '-qm',
      author
    ])
  }
  await appendHistoryCommit('Ava', 'const value = 1\n')
  await appendHistoryCommit('Ben', 'const value = 1\nconst ben = 2\n')
  await appendHistoryCommit('Chen', 'const value = 1\nconst ben = 2\nconst chen = 3\n')
  await appendHistoryCommit(
    'Dana',
    'const value = 1\nconst ben = 2\nconst chen = 3\nconst dana = 4\n'
  )

  const shallow = join(root, 'shallow')
  await git(root, ['clone', '--depth=1', `file://${repo}`, shallow])

  const before = await getBlame(shallow, 'shallow-history.js')
  expect(before).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Dana' }]
  })
  if (before.kind !== 'ready') {
    throw new Error('Expected a committed blame baseline')
  }

  await git(shallow, ['fetch', '--deepen=1', 'origin'])

  const after = await getBlame(shallow, 'shallow-history.js', {}, before.headOid)
  expect(after).toMatchObject({ kind: 'ready' })
  if (after.kind !== 'ready') {
    throw new Error('Expected a refreshed committed blame baseline')
  }
  expect(after.commits[after.ranges[2]]?.author).toBe('Chen')
})
