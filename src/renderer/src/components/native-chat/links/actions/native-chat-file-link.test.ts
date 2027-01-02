import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from '#shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { linkNativeChatFilePaths } from '#shared/native-chat/file-access/native-chat-file-link-tree'
import { resolveFileLinkPath } from '@/components/terminal-pane/links/files/terminal-file-link-target'
import { resolveNativeChatFileLink } from './native-chat-file-link'

describe('resolveNativeChatFileLink', () => {
  it('keeps HTML fragments separate from literal hashes in authored and detected Windows links', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'link', url: 'file:///C:/repo/C%23/story.html#final/characters' },
        { type: 'text', value: 'file:///C:/repo/C%23/story.html#final/settings' }
      ]
    }
    linkNativeChatFilePaths(tree, ({ pathText }) => pathText === 'C:/repo/C#/story.html', true)
    const context = { worktreeId: 'w', worktreePath: 'C:/repo', runtimeEnvironmentId: null }
    const page = { absolutePath: 'C:/repo/C#/story.html', line: null, column: null }
    expect(tree.children.map(({ url }) => resolveNativeChatFileLink(url, context))).toEqual([
      { ...page, htmlHash: '#final/characters' },
      { ...page, htmlHash: '#final/settings' }
    ])
  })

  it('opens a PDF at its page and never mixes it with an HTML fragment', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'link', url: './report.pdf#page=14' },
        { type: 'text', value: 'file:///w/report.pdf#page=14' },
        { type: 'link', url: './report.pdf#page=0' },
        { type: 'link', url: './x.html#page=3' }
      ]
    }
    linkNativeChatFilePaths(tree, ({ pathText }) => pathText === '/w/report.pdf')
    const context = { worktreeId: 'w', worktreePath: '/w', runtimeEnvironmentId: null }
    const pdf = { absolutePath: '/w/report.pdf', line: null, column: null }
    expect(tree.children.map(({ url }) => resolveNativeChatFileLink(url, context))).toEqual([
      { ...pdf, page: 14 },
      { ...pdf, page: 14 },
      pdf,
      { ...pdf, absolutePath: '/w/x.html', htmlHash: '#page=3' }
    ])
  })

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

  it.each([
    ['File "/src/app.py", line 12, in main', 12, null],
    ['"/src/app.ts":12:5 fails', 12, 5],
    ["near line 12 of file '/src/app.ts'", 12, null],
    ['/src/app.ts(12,5): error TS2322: nope', 12, 5]
  ])('opens the path in %s at the line written around it', (value, line, column) => {
    type Node = { type: string; url?: string; value?: string; children?: Node[] }
    const tree: Node = { type: 'root', children: [{ type: 'text', value }] }
    linkNativeChatFilePaths(tree, () => true)
    const url = tree.children?.find(({ type }) => type === 'link')?.url ?? ''
    expect(
      resolveNativeChatFileLink(url, {
        worktreeId: 'w',
        worktreePath: '/src',
        runtimeEnvironmentId: null
      })
    ).toMatchObject({ line, column })
  })

  it('reads `(12,5)` after a path in inline code as a position, after the name as written', () => {
    type Node = { type: string; url?: string; value?: string; children?: Node[] }
    const open = (value: string, ...files: string[]): unknown => {
      const tree: Node = { type: 'root', children: [{ type: 'inlineCode', value }] }
      linkNativeChatFilePaths(tree, ({ pathText }) => files.includes(pathText))
      return resolveNativeChatFileLink(tree.children?.[0]?.url ?? '', {
        worktreeId: 'w',
        worktreePath: '/src',
        runtimeEnvironmentId: null
      })
    }
    expect(open('/src/app.ts(12,5)', '/src/app.ts')).toMatchObject({
      absolutePath: '/src/app.ts',
      line: 12,
      column: 5
    })
    expect(open('/src/my app.ts(12,5)', '/src/my app.ts', '/src/my app.ts(12,5)')).toMatchObject({
      absolutePath: '/src/my app.ts(12,5)',
      line: null
    })
  })
})
