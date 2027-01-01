import type fsPromises from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { _waitForCheckoutIdLearningForTests, withCheckoutIds } from './checkout-id'
import { listWorktreesStrict } from './worktree-listing'

// Bun snapshots named imports. Read from the object instrumented by countIo.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof fsPromises }>()
  return new Proxy(actual, {
    get: (exports, key) => (key === 'default' ? exports.default : Reflect.get(exports.default, key))
  })
})

// #102299: adding marks to a refreshed list used to reread every registration.
it('adds checkout marks without reading files again', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-marks-')))
  const repo = join(root, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      ...args
    ])
  const io = countIo()
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    git('commit', '-q', '--allow-empty', '-m', 'start')
    let created = 0
    await expectIoAtScale(
      async (size) => {
        while (created < size) {
          git('worktree', 'add', '-q', '--detach', join(root, String(++created)))
        }
        const rows = await listWorktreesStrict(repo)
        await _waitForCheckoutIdLearningForTests(repo)
        return rows
      },
      async (rows) => {
        withCheckoutIds(repo, rows, {}, performance.now())
        await _waitForCheckoutIdLearningForTests(repo)
      },
      { n: 1, io, ceiling: { fs: 0, rpc: 0, sql: 0 } }
    )
  } finally {
    io.restore()
    rmSync(root, { recursive: true, force: true })
  }
})
