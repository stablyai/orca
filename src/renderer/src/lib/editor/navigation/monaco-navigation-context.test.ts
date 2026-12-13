import { describe, expect, it, vi } from 'vitest'
import * as monaco from 'monaco-editor'
import { buildNavigationTargetUri } from './monaco-navigation-context'

vi.mock('monaco-editor', async () => {
  const { URI } = await import('monaco-editor/esm/vs/base/common/uri.js')
  return { Uri: URI }
})
vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

describe('buildNavigationTargetUri', () => {
  it('keeps a literal backslash distinct from a separator under a POSIX root', () => {
    const backslash = buildNavigationTargetUri(monaco, '/repo/docs\\guide.ts', '/repo', 'wt', null)
    const slash = buildNavigationTargetUri(monaco, '/repo/docs/guide.ts', '/repo', 'wt', null)

    expect(backslash.toString()).not.toBe(slash.toString())
  })

  it('folds backslashes under a Windows root', () => {
    const backslash = buildNavigationTargetUri(
      monaco,
      'C:\\repo\\docs\\guide.ts',
      'C:\\repo',
      'wt',
      null
    )
    const slash = buildNavigationTargetUri(monaco, 'C:/repo/docs/guide.ts', 'C:\\repo', 'wt', null)

    expect(backslash.toString()).toBe(slash.toString())
    expect(backslash.path).toBe('/C:/repo/docs/guide.ts')
  })
})
