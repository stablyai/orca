import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from '../parsing/mobile-markdown-tree'
import { routeMarkdownHref } from './markdown-href-routing'
import {
  detectFilePathSegments,
  isFilePathCodeSpan,
  resolveFilePathCodeSpan,
  splitFilePathLineSuffix
} from './markdown-file-path-detection'

function linkedPaths(text: string): string[] {
  const segments = detectFilePathSegments(text)
  expect(segments.map((segment) => segment.value).join('')).toBe(text)
  return segments.flatMap((segment) => (segment.type === 'file' ? [segment.path] : []))
}

describe('detectFilePathSegments', () => {
  it.each([
    ['Open über/notes.md', ['über/notes.md']],
    ['Open u\u0308ber/notes.md', ['u\u0308ber/notes.md']],
    [
      'See src/компоненты/App.tsx and src/𝒜/Button.tsx',
      ['src/компоненты/App.tsx', 'src/𝒜/Button.tsx']
    ],
    ['Edit C:\\компоненты\\App.tsx:12:4', ['C:\\компоненты\\App.tsx:12:4']],
    ['Edit \\\\server\\share\\über\\notes.md', ['\\\\server\\share\\über\\notes.md']]
  ])('links full spaced non-ASCII paths: %s', (input, expected) => {
    expect(linkedPaths(input)).toEqual(expected)
  })

  it.each([
    'Edited src/组件/Button.tsx today',
    'Edited src/组件-v2/Button.tsx today',
    'Edited 项目A/src/main.ts and 备份2024/data.json',
    'Edited docs/user指南v2/intro.md and C:\\work\\my项目2\\src\\a.ts',
    'Edited C:\\组件\\Button.tsx and src/𠀀/Button.tsx',
    'Edited src/🎨/Button.tsx and src/❤️/Button.tsx and src/(group)/page.tsx',
    'Edited src/a.ts/组件/b.md and content/post.md/图片/a.png and docs/über.ts说明.md',
    'Edited ꀀꀀsrc/a.ts and 修改了src/a.ts and 查看文档/notes.md'
  ])('does not link partial tails or heads around non-ASCII folders: %s', (input) => {
    expect(linkedPaths(input)).toEqual([])
  })

  it.each([
    ['见./src/Button.tsx', ['src/Button.tsx']],
    [
      '打开C:\\src\\app.ts和见\\\\server\\share\\a.ts',
      ['C:\\src\\app.ts', '\\\\server\\share\\a.ts']
    ],
    ['エラー./src/a.ts与変更か\u3099../b.ts与𠀀~/c.md', ['src/a.ts', '../b.ts', '~/c.md']],
    [
      '（两处）src/a.ts、•src/b.ts、⚠️src/c.ts、①src/d.ts、1️⃣src/e.ts、ℹ️src/f.ts',
      ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts']
    ],
    [
      '⚠️C:\\src\\a.ts -C:\\src\\b.ts src/c.ts¹ ℹsrc/d.ts src/e.tsℹ️',
      ['C:\\src\\a.ts', 'C:\\src\\b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts']
    ],
    [
      '修改了 src/a.ts文件 and Die src/b.ts-Datei and src/c.ts를',
      ['src/a.ts', 'src/b.ts', 'src/c.ts']
    ],
    ['я правил src/app.ts:3', ['src/app.ts:3']]
  ])(
    'preserves valid boundaries and explicit roots after unspaced prose: %s',
    (input, expected) => {
      expect(linkedPaths(input)).toEqual(expected)
    }
  )

  it('rejects URLs and non-boundary extension suffixes', () => {
    expect(
      linkedPaths(
        'https://über.example.com/a/b.ts https://example.com/组件/a.ts https://example.com/a-./b.ts'
      )
    ).toEqual([])
    expect(linkedPaths('src/a.ts_bak src/a.ts~ src/a.tsü')).toEqual([])
  })

  it('links bare file:// URIs while preserving encoded colons and leaving non-file or invalid URIs plain', () => {
    const demoMock = 'file:///workspace/demo/mock.html'
    expect(
      linkedPaths(`Open ${demoMock} to review`).map((path) => splitFilePathLineSuffix(path))
    ).toEqual([{ path: '/workspace/demo/mock.html', line: null, column: null }])
    expect(linkedPaths(`See (${demoMock}).`).map((path) => splitFilePathLineSuffix(path))).toEqual([
      { path: '/workspace/demo/mock.html', line: null, column: null }
    ])
    expect(
      linkedPaths(`Check ${demoMock}:42:7 and file:///tmp/preview/a.ts#L12`).map((path) =>
        splitFilePathLineSuffix(path)
      )
    ).toEqual([
      { path: '/workspace/demo/mock.html', line: 42, column: 7 },
      { path: '/tmp/preview/a.ts', line: 12, column: null }
    ])
    expect(
      linkedPaths(
        'Open file:///tmp/name%3A123 and file:///tmp/name%3A123:42:7 and file:///tmp/name%3A123#L12 and file:///tmp/name%3A123#line-12'
      ).map((path) => splitFilePathLineSuffix(path))
    ).toEqual([
      { path: '/tmp/name:123', line: null, column: null },
      { path: '/tmp/name:123', line: 42, column: 7 },
      { path: '/tmp/name:123', line: 12, column: null },
      { path: '/tmp/name:123', line: 12, column: null }
    ])
    expect(
      linkedPaths('Windows file:///C:/Users/demo/mock.html and file:///tmp/my%20file.html').map(
        (path) => splitFilePathLineSuffix(path)
      )
    ).toEqual([
      { path: 'C:/Users/demo/mock.html', line: null, column: null },
      { path: '/tmp/my file.html', line: null, column: null }
    ])
    expect(
      linkedPaths(`Compare ${demoMock} with src/app.ts`).map((path) =>
        splitFilePathLineSuffix(path)
      )
    ).toEqual([
      { path: '/workspace/demo/mock.html', line: null, column: null },
      { path: 'src/app.ts', line: null, column: null }
    ])
    expect(
      linkedPaths(
        'Ignore file:/// file:///tmp/preview/ file://remote.example/etc/passwd https://example.com/mock.html http://localhost:3000/mock.html mailto:a@b.com https://example.com/file:///a/b.html custom+file:///tmp/a.ts custom-file:///tmp/a.ts custom.file:///tmp/a.ts'
      )
    ).toEqual([])
    expect(detectFilePathSegments('Open file:///tmp/a.ts。')).toEqual([
      { type: 'text', value: 'Open ' },
      { type: 'file', value: 'file:///tmp/a.ts', path: 'file:///tmp/a.ts' },
      { type: 'text', value: '。' }
    ])
    expect(
      linkedPaths('（file:///tmp/a.ts），file:///tmp/b.ts、file:///tmp/c.ts；「file:///tmp/d.ts」')
    ).toEqual(['file:///tmp/a.ts', 'file:///tmp/b.ts', 'file:///tmp/c.ts', 'file:///tmp/d.ts'])
  })
})

describe('isFilePathCodeSpan', () => {
  it('accepts non-ASCII filenames and rejects malformed spans', () => {
    for (const valid of [
      '按钮.tsx',
      '按钮.tsx:12:4',
      'über.md',
      'u\u0308ber.md',
      'файл.ts',
      '𝒜.ts',
      'src/组件/Button.tsx'
    ]) {
      expect(isFilePathCodeSpan(valid)).toBe(true)
    }
    for (const invalid of [
      'a<b>.ts',
      'foo(bar).ts',
      'https://example.com/a.ts',
      'notes.unknown',
      'ℹ.ts'
    ]) {
      expect(isFilePathCodeSpan(invalid)).toBe(false)
    }
  })

  it('resolves file:// inline code spans with encoded colons and routes explicit file:// markdown links', () => {
    const demoMock = 'file:///workspace/demo/mock.html'
    expect(isFilePathCodeSpan(demoMock)).toBe(true)
    expect(splitFilePathLineSuffix(resolveFilePathCodeSpan(demoMock) ?? '')).toEqual({
      path: '/workspace/demo/mock.html',
      line: null,
      column: null
    })
    expect(splitFilePathLineSuffix(resolveFilePathCodeSpan(`${demoMock}#L12`) ?? '')).toEqual({
      path: '/workspace/demo/mock.html',
      line: 12,
      column: null
    })
    expect(
      splitFilePathLineSuffix(resolveFilePathCodeSpan('file:///tmp/name%3A123') ?? '')
    ).toEqual({
      path: '/tmp/name:123',
      line: null,
      column: null
    })
    expect(splitFilePathLineSuffix(resolveFilePathCodeSpan('file:///tmp/a.ts。') ?? '')).toEqual({
      path: '/tmp/a.ts。',
      line: null,
      column: null
    })
    const explicitCjkDotRoute = routeMarkdownHref('file:///tmp/a.ts。')
    expect(explicitCjkDotRoute).toEqual({ kind: 'file', pathText: 'file:///tmp/a.ts。' })
    if (explicitCjkDotRoute.kind === 'file') {
      expect(splitFilePathLineSuffix(explicitCjkDotRoute.pathText)).toEqual({
        path: '/tmp/a.ts。',
        line: null,
        column: null
      })
    }
    for (const invalid of [
      'file:///',
      'file:///tmp/preview/',
      'file://remote.example/etc/passwd',
      'https://example.com/mock.html'
    ]) {
      expect(resolveFilePathCodeSpan(invalid)).toBeNull()
      expect(isFilePathCodeSpan(invalid)).toBe(false)
    }

    const encodedColonUri = 'file:///tmp/name%3A123'
    const encodedColonLineUri = 'file:///tmp/name%3A123#L12'
    const lineAliasUri = 'file:///tmp/a.ts#line-12'
    const encodedColonLineAliasUri = 'file:///tmp/name%3A123#line-12'
    const lineAliasOverrideUri = 'file:///tmp/name%3A123:10#line12C4'
    const tree = parseMobileMarkdownTree(
      `[Demo mock](${demoMock}), <${demoMock}>, [Encoded](${encodedColonUri}), [Encoded line](${encodedColonLineUri}), [Source](${lineAliasUri}), [Encoded alias](${encodedColonLineAliasUri}), and [Override](${lineAliasOverrideUri})`,
      false
    )
    const paragraph = tree.children[0]
    expect(paragraph?.type).toBe('paragraph')
    const hrefs =
      paragraph?.type === 'paragraph'
        ? paragraph.children.flatMap((child) => (child.type === 'link' ? [child.url] : []))
        : []
    expect(hrefs).toEqual([
      demoMock,
      demoMock,
      encodedColonUri,
      encodedColonLineUri,
      lineAliasUri,
      encodedColonLineAliasUri,
      lineAliasOverrideUri
    ])
    expect(
      hrefs.map((href) => {
        const route = routeMarkdownHref(href)
        if (route.kind !== 'file') {
          throw new Error(`Expected file route for ${href}`)
        }
        return splitFilePathLineSuffix(route.pathText)
      })
    ).toEqual([
      { path: '/workspace/demo/mock.html', line: null, column: null },
      { path: '/workspace/demo/mock.html', line: null, column: null },
      { path: '/tmp/name:123', line: null, column: null },
      { path: '/tmp/name:123', line: 12, column: null },
      { path: '/tmp/a.ts', line: 12, column: null },
      { path: '/tmp/name:123', line: 12, column: null },
      { path: '/tmp/name:123', line: 12, column: 4 }
    ])
  })
})
