// Guards #61905: stripping glued Orca context blocks and memory topic notices must run in linear time without rescanning trailing text.

import { beforeEach, expect, it, vi } from 'vitest'
import type * as ContinuationStrip from './antigravity-continuation-context-strip'

vi.mock('./antigravity-continuation-context-strip', async (original) => {
  const actual = await original<typeof ContinuationStrip>()
  return { ...actual, scanLineEnd: vi.fn(actual.scanLineEnd) }
})

import { scanLineEnd } from './antigravity-continuation-context-strip'
import { stripAntigravityOrcaContextPrefix } from './antigravity-orca-context-strip'

beforeEach(() => {
  vi.clearAllMocks()
})

it('scans the trailing line once across 160,000 glued Orca bracket blocks', () => {
  const glued = `${'[Orca: x]'.repeat(160_000)}Check build`

  expect(stripAntigravityOrcaContextPrefix(glued)).toBe('Check build')
  expect(scanLineEnd).toHaveBeenCalledTimes(1)
})
