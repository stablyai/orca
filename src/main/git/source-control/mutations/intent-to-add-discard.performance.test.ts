// Perf contract (#57346): a bulk stage that rejects all N intent-to-add removals costs one apply and
// one index recheck, not 2N-1 serial `git apply` processes.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { applyEmptyIndexRemovals } from './intent-to-add-discard'

describe.skipIf(process.platform === 'win32')('rejected intent-to-add removal contract', () => {
  let scratch: string

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'orca-intent-to-add-perf-'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await removeTree(scratch)
  })

  it.each([10, 100])('spawns 2 Git children when all %i entries were staged', async (count) => {
    const repo = join(scratch, 'repo')
    const traceFile = join(scratch, 'trace.jsonl')
    await mkdir(repo)
    const names = Array.from({ length: count }, (_, index) => `new-${index}.txt`)
    await Promise.all(names.map((name) => writeFile(join(repo, name), 'staged\n')))
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })

    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
    vi.stubEnv('GIT_TRACE2_EVENT', traceFile)
    const removed = await applyEmptyIndexRemovals(
      repo,
      names.map((name) => ({ repoRelativePath: name, mode: '100644', filePaths: [name] }))
    )
    vi.unstubAllEnvs()

    expect(removed).toEqual([])
    const trace = await readFile(traceFile, 'utf8')
    expect(trace.match(/"event":"start"/g)).toHaveLength(2)
    const tracked = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' })
    expect(tracked.trim().split('\n').sort()).toEqual(names.toSorted())
  })
})
