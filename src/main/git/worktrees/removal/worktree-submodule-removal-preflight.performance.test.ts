// Perf contract (#76537): forced worktree removal preflight scales linearly with initialized
// submodules (1 + 5*S Git children) and spawns zero Git children when discardSubmoduleWork is set.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'

function git(args: string[], cwd: string): void {
  execFileSync(
    'git',
    [
      '-c',
      'protocol.file.allow=always',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      ...args
    ],
    { cwd, stdio: 'pipe' }
  )
}

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  git(['init', '-q'], path)
  git(['commit', '-q', '--allow-empty', '-m', 'seed'], path)
}

async function createWorktreeWithSubmodules(scratch: string, count: number): Promise<string> {
  const origin = join(scratch, `origin-${count}`)
  const repo = join(scratch, `repo-${count}`)
  const worktree = join(scratch, `feature-${count}`)
  await initRepo(origin)
  await initRepo(repo)
  for (let index = 0; index < count; index += 1) {
    git(['submodule', 'add', '-q', origin, `sub-${index}`], repo)
  }
  git(['commit', '-qm', `add ${count} submodules`], repo)
  git(['worktree', 'add', '-q', worktree, '-b', 'feature'], repo)
  git(['submodule', 'update', '-q', '--init'], worktree)
  // An untracked parent file exercises the forced preflight path rather than unforced clean status.
  await writeFile(join(worktree, 'dirty.txt'), 'dirty\n')
  return worktree
}

async function countGitChildren(traceFile: string, run: () => Promise<void>): Promise<number> {
  const saved = {
    GIT_TRACE2_EVENT: process.env.GIT_TRACE2_EVENT,
    GIT_TRACE2_PARENT_SID: process.env.GIT_TRACE2_PARENT_SID,
    GIT_TRACE2_PARENT_NAME: process.env.GIT_TRACE2_PARENT_NAME,
    ORCA_CHILD_PROCESS_WORKER_DISABLED: process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED
  }
  process.env.GIT_TRACE2_EVENT = traceFile
  delete process.env.GIT_TRACE2_PARENT_SID
  delete process.env.GIT_TRACE2_PARENT_NAME
  process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED = '1'
  try {
    await run()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
  const content = await readFile(traceFile, 'utf8').catch(() => '')
  let starts = 0
  for (const line of content.split('\n')) {
    if (!line.trim()) {
      continue
    }
    const event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      'event' in event &&
      event.event === 'start' &&
      'sid' in event &&
      typeof event.sid === 'string' &&
      !event.sid.includes('/')
    ) {
      starts += 1
    }
  }
  return starts
}

describe.skipIf(process.platform === 'win32')(
  'forced submodule removal preflight scale contract',
  { timeout: 60_000 },
  () => {
    const scratchDirs: string[] = []

    afterEach(async () => {
      for (const dir of scratchDirs.splice(0)) {
        await removeTree(dir)
      }
    })

    it('spawns 1 + 5*S Git children on forced preflight and 0 with discardSubmoduleWork', async () => {
      const scratch = await realpath(
        await mkdtemp(join(tmpdir(), 'orca-submodule-preflight-perf-'))
      )
      scratchDirs.push(scratch)

      const worktree1 = await createWorktreeWithSubmodules(scratch, 1)
      const countAt1 = await countGitChildren(join(scratch, 'trace-1.jsonl'), () =>
        assertWorktreeCleanForRemoval(worktree1, true)
      )
      expect(countAt1).toBe(6)

      const worktree10 = await createWorktreeWithSubmodules(scratch, 10)
      const countAt10 = await countGitChildren(join(scratch, 'trace-10.jsonl'), () =>
        assertWorktreeCleanForRemoval(worktree10, true)
      )
      expect(countAt10).toBe(51)

      const countWithWaiver = await countGitChildren(join(scratch, 'trace-10-waiver.jsonl'), () =>
        assertWorktreeCleanForRemoval(worktree10, true, { discardSubmoduleWork: true })
      )
      expect(countWithWaiver).toBe(0)
    })
  }
)
