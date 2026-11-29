import { describe, expect, it } from 'vitest'
import { resolveLspNavigationPath } from './monaco-lsp-navigation'

describe('LSP cross-file navigation', () => {
  it.each([
    ['/repo', '', '/repo/Caller.kt', '/repo/Caller.kt'],
    ['C:\\repo', '', '/c:/repo/Caller.kt', 'C:\\repo\\Caller.kt'],
    ['C:/repo', '', '/c:/repo/core/Greeter.java', 'C:/repo/core/Greeter.java'],
    [
      '\\\\server\\share\\repo',
      'server',
      '/share/repo/Caller.kt',
      '\\\\server\\share\\repo\\Caller.kt'
    ],
    ['/repo', '', '/repo/a b.kt', '/repo/a b.kt']
  ])('resolves host paths for %s', (root, authority, path, expected) => {
    expect(resolveLspNavigationPath({ scheme: 'file', authority, path }, root)?.filePath).toBe(
      expected
    )
  })

  it.each([
    ['file', '', '/repo/../secret.kt'],
    ['file', '', '/repo-other/Caller.kt'],
    ['file', 'other-host', '/repo/Caller.kt'],
    ['jar', '', '/repo/library.jar'],
    ['https', '', '/repo/Caller.kt']
  ])('rejects unsupported or out-of-workspace destinations %s:%s%s', (scheme, authority, path) => {
    expect(resolveLspNavigationPath({ scheme, authority, path }, '/repo')).toBeNull()
  })
})
