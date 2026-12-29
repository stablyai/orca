import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { linkNativeChatFilePaths } from '#shared/native-chat/file-access/native-chat-file-link-tree'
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
    ['C:reports/a.txt', 'C:\\workspace', undefined, 'C:/workspace/reports/a.txt'],
    ['c:..\\notes.md', 'C:\\workspace\\app', undefined, 'C:/workspace/notes.md'],
    ['D:reports/a.txt', 'C:\\workspace', undefined, undefined],
    ['C:reports/a.txt', '\\\\nas\\share\\repo', undefined, undefined],
    [
      'a:b.txt',
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo',
      undefined,
      '//wsl.localhost/Ubuntu/home/u/repo/a:b.txt'
    ],
    ['C:reports/a.txt', 'C:\\workspace', '/c/workspace', 'C:/workspace/reports/a.txt'],
    ['D:reports/a.txt', 'C:\\workspace', '/c/workspace', undefined],
    ['a:b.txt', '/home/u/workspace', undefined, '/home/u/workspace/a:b.txt'],
    ['D:/reports/a.txt', 'C:\\workspace', undefined, 'D:/reports/a.txt']
  ])(
    'resolves literal path %s in %s (base %s) without misreading Windows drive-relative paths',
    (path, worktreePath, pathBase, expected) => {
      const clicked = resolveNativeChatFileLink(createNativeChatFileHref(path, 'literal'), {
        worktreeId: 'w',
        worktreePath,
        ...(pathBase ? { pathBase } : {}),
        runtimeEnvironmentId: null
      })
      expect(clicked?.absolutePath).toBe(expected)
    }
  )

  it.each([
    ['/src/C#/Billing/Program.cs:7', '/src/C#/Billing/Program.cs', 7],
    ['C:\\src\\C# Projects\\App.cs#L3', 'C:/src/C# Projects/App.cs', 3],
    ['/src/C#/api.yaml#/paths/users', '/src/C#/api.yaml', null]
  ])('keeps the `#` of a folder name in %s', (href, absolutePath, line) => {
    expect(
      resolveNativeChatFileLink(href, {
        worktreeId: 'w',
        worktreePath: '/src',
        runtimeEnvironmentId: null
      })
    ).toMatchObject({ absolutePath, line })
  })

  it('keeps a Markdown heading through the chat rewrite and tells it from a line location', () => {
    const links = [
      './한글%20%23draft.md#%EC%98%88%EC%82%B0',
      'file:///repo/plan.md#budget',
      'plan%23budget.md',
      'src/a.ts#budget',
      'plan.md#l2-cache',
      'plan.md#l2-3-cache',
      'plan.md#l10%2D20-notes',
      'plan.md#L10-L%32%30',
      'plan.md#L10C5-L20C3',
      'plan.md#L10-L20,L30-L40',
      'plan.md#L10.'
    ].map((url) => {
      const link = { type: 'link', url, children: [{ type: 'text', value: 'a' }] }
      linkNativeChatFilePaths(
        { type: 'paragraph', children: [link] },
        () => true,
        false,
        undefined,
        undefined,
        true
      )
      return resolveNativeChatFileLink(link.url, {
        worktreeId: 'w',
        worktreePath: '/repo',
        runtimeEnvironmentId: null
      })
    })
    const top = { line: null, column: null }
    expect(links).toEqual([
      // An encoded `#` stays in the filename; the heading stays percent-encoded for the editor.
      { ...top, absolutePath: '/repo/한글 #draft.md', anchor: '%EC%98%88%EC%82%B0' },
      { ...top, absolutePath: '/repo/plan.md', anchor: 'budget' },
      { ...top, absolutePath: '/repo/plan#budget.md' },
      { ...top, absolutePath: '/repo/src/a.ts', anchor: 'budget' },
      { ...top, absolutePath: '/repo/plan.md', anchor: 'l2-cache' },
      { ...top, absolutePath: '/repo/plan.md', anchor: 'l2-3-cache' },
      { ...top, absolutePath: '/repo/plan.md', anchor: 'l10%2D20-notes' },
      { absolutePath: '/repo/plan.md', line: 10, column: null },
      { absolutePath: '/repo/plan.md', line: 10, column: 5 },
      { absolutePath: '/repo/plan.md', line: 10, column: null },
      { absolutePath: '/repo/plan.md', line: 10, column: null }
    ])
  })
})
