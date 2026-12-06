import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { temporaryEntryKeptBy, type TemporaryScanBudget } from './native-chat-temporary-entry-state'

// PR 42410: per-file cache metadata exceeded cleanup budgets and retained disposable builds forever.
it('ignores proven cache payload metadata within its bounded marker scan but retains nested Git history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-generated-budget-'))
  try {
    const cache = join(root, 'node_modules')
    await mkdir(cache)
    await Promise.all(
      Array.from({ length: 300 }, (_, index) => writeFile(join(cache, String(index)), 'cache'))
    )
    const budget = (): TemporaryScanBudget => {
      let visits = 0
      return {
        check: async () => {
          if (++visits > 32) {
            throw new Error('Exceeded marker scan work budget')
          }
        },
        incomplete: () => {
          throw new Error('Incomplete marker scan')
        }
      }
    }
    const policy = { retainGit: false, generatedRoots: new Set([cache]) }
    expect(await temporaryEntryKeptBy(root, Infinity, budget(), false, policy)).toBeNull()
    await mkdir(join(cache, 'only-history', 'objects'), { recursive: true })
    await mkdir(join(cache, 'only-history', 'refs'))
    await writeFile(join(cache, 'only-history', 'HEAD'), 'ref: refs/heads/main')
    expect(await temporaryEntryKeptBy(root, Infinity, budget(), false, policy)).toBe('git')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
