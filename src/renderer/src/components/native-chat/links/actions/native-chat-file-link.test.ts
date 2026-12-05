import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { resolveFileLinkPath } from '@/components/terminal-pane/links/files/terminal-file-link-target'
import { resolveNativeChatFileLink } from './native-chat-file-link'

describe('resolveNativeChatFileLink', () => {
  it.each(['E:\\repo', '\\\\wsl.localhost\\Ubuntu\\home\\u\\p', '\\\\nas\\share\\repo'])(
    'opens detected /E:/ text in %s where the existence check looked',
    (worktreePath) => {
      const [link] = extractTerminalFileLinks('/E:/proj/a.ts', true)
      const checked = resolveFileLinkPath(link, {
        cwd: worktreePath,
        worktreeId: 'w',
        worktreePath
      })
      const clicked = resolveNativeChatFileLink(createNativeChatFileHref(link.displayText), {
        worktreeId: 'w',
        worktreePath,
        runtimeEnvironmentId: null
      })
      expect([checked?.absolutePath, clicked?.absolutePath]).toEqual([
        'E:/proj/a.ts',
        'E:/proj/a.ts'
      ])
    }
  )

  it.each([
    ['C:reports/a.txt', 'C:\\workspace', 'C:/workspace/reports/a.txt'],
    ['c:..\\notes.md', 'C:\\workspace\\app', 'C:/workspace/notes.md'],
    ['D:reports/a.txt', 'C:\\workspace', undefined],
    ['C:reports/a.txt', '/home/u/workspace', undefined]
  ])(
    'opens a drive-relative tool path %s from %s on that drive only',
    (path, worktreePath, expected) => {
      const clicked = resolveNativeChatFileLink(createNativeChatFileHref(path, 'literal'), {
        worktreeId: 'w',
        worktreePath,
        runtimeEnvironmentId: null
      })
      expect(clicked?.absolutePath).toBe(expected)
    }
  )

  it('still opens a fully qualified drive path from another drive', () => {
    const clicked = resolveNativeChatFileLink(
      createNativeChatFileHref('D:/reports/a.txt', 'literal'),
      {
        worktreeId: 'w',
        worktreePath: 'C:\\workspace',
        runtimeEnvironmentId: null
      }
    )
    expect(clicked?.absolutePath).toBe('D:/reports/a.txt')
  })
})
