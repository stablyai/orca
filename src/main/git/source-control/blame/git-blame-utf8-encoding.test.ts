import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getBlame } from './git-blame-read'

installRealWorkerThreadChildProcesses()

let repo: string | undefined

afterEach(async () => {
  if (repo) {
    await removeTree(repo)
  }
})

it('reads blame authors and summaries as UTF-8 when i18n.logOutputEncoding is non-UTF-8', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-git-blame-utf8-'))
  repo = dir
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: dir })
  await git(['init', '-q'])
  await writeFile(join(dir, 'notes.txt'), 'line 1\n')
  await git(['add', '--', 'notes.txt'])
  await git([
    '-c',
    'user.name=张伟',
    '-c',
    'user.email=zhangwei@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=.git/hooks',
    'commit',
    '-qm',
    '修复登录问题'
  ])
  await git(['config', 'i18n.logOutputEncoding', 'GBK'])

  const result = await getBlame(dir, 'notes.txt')

  expect(result).toMatchObject({
    kind: 'ready',
    commits: [{ author: '张伟', summary: '修复登录问题' }]
  })
})
