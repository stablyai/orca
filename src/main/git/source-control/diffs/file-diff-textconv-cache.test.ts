import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getDiff } from './file-diff'

installRealWorkerThreadChildProcesses()

let root: string
afterEach(async () => {
  vi.useRealTimers()
  if (root) {
    await removeTree(root)
  }
})

it('refreshes a cached gzip diff when its textconv config or attributes are enabled', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-diff-textconv-cache-'))
  const repo = join(root, 'repo')
  await mkdir(repo)
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: repo })
  await git(['init', '-q'])
  await writeFile(join(repo, '.gitattributes'), 'first.json.gz diff=gunzip\n')
  for (const path of ['first.json.gz', 'second.json.gz']) {
    await writeFile(join(repo, path), gzipSync('{"version":1}\n'))
  }
  await git(['add', '.'])
  await git([
    '-c',
    'user.name=Diff Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=.git/hooks',
    'commit',
    '-qm',
    'initial gzip files'
  ])
  for (const path of ['first.json.gz', 'second.json.gz']) {
    await writeFile(join(repo, path), gzipSync('{"version":2}\n'))
  }
  await git(['add', '.'])
  const converter = join(root, 'gunzip.cjs')
  await writeFile(
    converter,
    "process.stdout.write(require('node:zlib').gunzipSync(require('node:fs').readFileSync(process.argv[2])))\n"
  )
  // Files older than the stamp's racy-write margin can enter the settled cache.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 5_000)
  expect(await getDiff(repo, 'first.json.gz', true)).toMatchObject({ kind: 'binary' })
  const node = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath
  await git([
    'config',
    'diff.gunzip.textconv',
    `${quotePosixShell(node)} ${quotePosixShell(converter)}`
  ])
  expect(await getDiff(repo, 'first.json.gz', true)).toMatchObject({
    kind: 'text',
    originalContent: '{"version":1}\n',
    modifiedContent: '{"version":2}\n'
  })

  expect(await getDiff(repo, 'second.json.gz', true)).toMatchObject({ kind: 'binary' })
  await writeFile(join(repo, '.gitattributes'), '*.json.gz diff=gunzip\n')
  expect(await getDiff(repo, 'second.json.gz', true)).toMatchObject({
    kind: 'text',
    originalContent: '{"version":1}\n',
    modifiedContent: '{"version":2}\n'
  })
})
