import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { describe, expect, it } from 'vitest'
import { buildNavigationTargetUri } from './monaco-navigation-context'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only Uri.from is read, and the real URI module backs the double.
const monaco = {
  Uri: { from: (parts: Parameters<typeof URI.from>[0]) => URI.from(parts) }
} as unknown as Parameters<typeof buildNavigationTargetUri>[0]

describe('buildNavigationTargetUri', () => {
  it('keeps a POSIX backslash from aliasing a nested path', () => {
    const backslash = buildNavigationTargetUri(monaco, '/repo/docs\\guide.ts', 'wt', null)
    const nested = buildNavigationTargetUri(monaco, '/repo/docs/guide.ts', 'wt', null)

    expect(backslash.toString()).not.toBe(nested.toString())
    expect(backslash.toString()).toContain('%5C')
  })

  it('folds a Windows path separator', () => {
    const backslash = buildNavigationTargetUri(monaco, 'C:\\repo\\src\\guide.ts', 'wt', null)
    const slashed = buildNavigationTargetUri(monaco, 'C:/repo/src/guide.ts', 'wt', null)

    expect(backslash.toString()).toBe(slashed.toString())
  })
})
