import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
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

it('refreshes a linked worktree when a deeper clone lets blame skip the ignored tip', async () => {
  const clone = join(root, 'shallow')
  const linked = join(root, 'linked')
  await git(root, ['clone', '-q', '--depth=1', pathToFileURL(repo).href, clone])
  await git(clone, ['worktree', 'add', '-q', '--detach', linked, 'HEAD'])
  await writeFile(join(linked, 'ignore-revisions'), `${secondFormat}\n`)
  await git(linked, ['config', 'blame.ignoreRevsFile', 'ignore-revisions'])

  const before = await getBlame(linked, 'src/code.js')
  expect(before).toMatchObject({ kind: 'ready', commits: [{ author: 'Formatter Two' }] })
  if (before.kind !== 'ready') {
    throw new Error('Expected a committed blame baseline')
  }
  await git(clone, ['fetch', '-q', '--deepen=1'])
  const after = await getBlame(linked, 'src/code.js', {}, before.headOid)
  expect(after).toMatchObject({ kind: 'ready', commits: [{ author: 'Formatter One' }] })
  if (after.kind !== 'ready') {
    throw new Error('Expected a changed blame baseline')
  }
  expect(after.headOid).not.toBe(before.headOid)
  expect(await getBlame(linked, 'src/code.js')).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Formatter One' }]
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

it('keeps concurrent blame reads at the same HEAD separate when worktrees map authors differently', async () => {
  const other = join(root, 'other')
  await git(repo, ['worktree', 'add', '--detach', '-q', other, 'HEAD'])
  await writeFile(
    join(other, '.mailmap'),
    'Casey <casey@example.invalid> <fixture@example.invalid>\n'
  )

  const [original, mapped] = await Promise.all([
    getBlame(repo, 'code.js'),
    getBlame(other, 'code.js')
  ])
  expect(original).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Formatter Two', authorEmail: 'fixture@example.invalid' }]
  })
  expect(mapped).toMatchObject({
    kind: 'ready',
    commits: [{ author: 'Casey', authorEmail: 'casey@example.invalid' }]
  })
})

it('isolates cached and concurrent blame by worktree when config is unverified (WSL)', async () => {
  vi.spyOn(stampedGitConfig, 'readStampedGitConfig').mockResolvedValue(null)
  const configured = join(root, 'configured')
  const other = join(root, 'other')
  await git(repo, ['worktree', 'add', '--detach', '-q', configured, 'HEAD'])
  await git(repo, ['worktree', 'add', '--detach', '-q', other, 'HEAD'])
  await git(repo, ['config', 'extensions.worktreeConfig', 'true'])
  await writeFile(join(configured, 'ignore-revisions'), `${firstFormat}\n${secondFormat}\n`)
  await git(configured, ['config', '--worktree', 'blame.ignoreRevsFile', 'ignore-revisions'])

  const original = { kind: 'ready', commits: [{ author: 'Original' }] }
  const formatted = { kind: 'ready', commits: [{ author: 'Formatter Two' }] }
  const blame = await getBlame(configured, 'code.js')
  expect(blame).toMatchObject(original)
  const otherBlame = await getBlame(other, 'code.js')
  expect.soft(otherBlame).toMatchObject(formatted)
  if (blame.kind !== 'ready') {
    throw new Error('Expected a committed blame baseline')
  }
  expect(await getBlame(configured, 'code.js', {}, blame.headOid)).toEqual({ kind: 'unchanged' })
  expect(await getBlame(configured, 'code.js')).toBe(blame)
  expect(await getBlame(other, 'code.js')).toBe(otherBlame)

  const concurrent = await Promise.all([
    getBlame(configured, 'src/code.js'),
    getBlame(other, 'src/code.js')
  ])
  expect(concurrent).toMatchObject([original, formatted])
})
