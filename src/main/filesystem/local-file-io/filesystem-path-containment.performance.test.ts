// Guards PR #78086 follow-up: Set-backed allowed-root containment must stay O(path depth), not O(root count).
import type * as NodePath from 'node:path'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const counters = vi.hoisted(() => ({ relativeCalls: 0 }))

vi.mock('node:path', async (importOriginal) => {
  const actual = await importOriginal<typeof NodePath>()
  return {
    ...actual,
    relative: (...args: Parameters<typeof actual.relative>) => {
      counters.relativeCalls += 1
      return actual.relative(...args)
    }
  }
})

const { isDescendantOrEqualToAnyAsync } = await import('./filesystem-path-containment')

async function countComparisonsForRoots(rootCount: number): Promise<{
  relativeCalls: number
  setIterations: number
}> {
  const base = resolve('worktrees')
  const roots = new Set<string>()
  for (let i = 0; i < rootCount; i += 1) {
    roots.add(join(base, `wt-${i}`))
  }
  const target = join(base, `wt-${rootCount - 1}`, 'src', 'index.ts')
  const iteratorSpy = vi.spyOn(roots, Symbol.iterator)
  counters.relativeCalls = 0
  try {
    expect(await isDescendantOrEqualToAnyAsync(target, roots)).toBe(true)
    return {
      relativeCalls: counters.relativeCalls,
      setIterations: iteratorSpy.mock.calls.length
    }
  } finally {
    iteratorSpy.mockRestore()
  }
}

describe('isDescendantOrEqualToAnyAsync Set lookup performance contract', () => {
  it('keeps path comparisons constant at 100 and 1,000 roots without iterating the Set', async () => {
    expect(await countComparisonsForRoots(100)).toEqual({
      relativeCalls: 1,
      setIterations: 0
    })
    expect(await countComparisonsForRoots(1_000)).toEqual({
      relativeCalls: 1,
      setIterations: 0
    })
  })
})
