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
      'plan.md#l2-cache',
      'plan.md#L10C5-L20C3',
      'page.html#%EC%98%88%EC%82%B0',
      'page.html:10#budget'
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
      { ...top, absolutePath: '/repo/plan.md', anchor: 'l2-cache' },
      { absolutePath: '/repo/plan.md', line: 10, column: 5 },
      // A page's fragment is for the browser, never a heading.
      { ...top, absolutePath: '/repo/page.html', htmlHash: '#%EC%98%88%EC%82%B0' },
      { absolutePath: '/repo/page.html', line: 10, column: null }
    ])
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

  it.each([
    [
      'text',
      'file:///demo/page.html#L12—notes',
      {
        absolutePath: '/demo/page.html',
        line: null,
        column: null,
        htmlHash: '#L12%E2%80%94notes'
      }
    ],
    [
      'text',
      '"file:///demo/page.html#L12—notes"',
      {
        absolutePath: '/demo/page.html',
        line: null,
        column: null,
        htmlHash: '#L12%E2%80%94notes'
      }
    ],
    [
      'inlineCode',
      'file:///demo/page.htm#L12，請查看',
      {
        absolutePath: '/demo/page.htm',
        line: null,
        column: null,
        htmlHash: '#L12%EF%BC%8C%E8%AB%8B%E6%9F%A5%E7%9C%8B'
      }
    ],
    [
      'text',
      'file:///demo/page.HTML?v=1#L12C3-L15…x',
      {
        absolutePath: '/demo/page.HTML',
        line: null,
        column: null,
        htmlHash: '#L12C3-L15%E2%80%A6x'
      }
    ]
  ])('keeps HTML section hashes in auto-detected %s %s', (nodeType, value, expected) => {
    type Node = { type: string; url?: string; value?: string; children?: Node[] }
    const files = ['/demo/page.html', '/demo/page.htm', '/demo/page.HTML']
    const tree: Node = { type: 'root', children: [{ type: nodeType, value }] }
    linkNativeChatFilePaths(tree, ({ pathText }) => files.includes(pathText))
    const url = tree.children?.find(({ type }) => type === 'link')?.url ?? ''
    expect(
      resolveNativeChatFileLink(url, {
        worktreeId: 'w',
        worktreePath: '/demo',
        runtimeEnvironmentId: null
      })
    ).toEqual(expected)
  })

  it('keeps HTML section hashes while preserving line positions in a mixed chat message', () => {
    type Node = { type: string; url?: string; value?: string; children?: Node[] }
    const files = ['/demo/page.html', '/demo/app.ts']
    const tree: Node = {
      type: 'root',
      children: [
        {
          type: 'text',
          value: [
            'Check file:///demo/page.html#L12—notes and file:///demo/page.html#L12',
            'Ending file:///demo/page.html#L12。 file:///demo/page.html#L12。） file:///demo/page.html#L12。؟ file:///demo/page.html#L12。” file:///demo/page.html#L12， file:///demo/page.html#L12—',
            'Query file:///demo/page.html?v=1:7:31#section and file:///demo/page.html?v=1:7:31，notes#sec',
            'Also file:///demo/app.ts#L12，請查看'
          ].join(' ')
        },
        { type: 'inlineCode', value: 'file:///demo/page.html#L12。' },
        { type: 'text', value: '    at file:///demo/page.html#section:7:31' }
      ]
    }
    linkNativeChatFilePaths(tree, ({ pathText }) => files.includes(pathText))
    const context = { worktreeId: 'w', worktreePath: '/demo', runtimeEnvironmentId: null }
    const resolved = (tree.children ?? [])
      .filter(({ type }) => type === 'link')
      .map(({ url }) => resolveNativeChatFileLink(url, context))
    expect(resolved).toEqual([
      {
        absolutePath: '/demo/page.html',
        line: null,
        column: null,
        htmlHash: '#L12%E2%80%94notes'
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 7,
        column: 31
      },
      {
        absolutePath: '/demo/page.html',
        line: 7,
        column: 31
      },
      {
        absolutePath: '/demo/app.ts',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 12,
        column: null
      },
      {
        absolutePath: '/demo/page.html',
        line: 7,
        column: 31
      }
    ])
  })
})
