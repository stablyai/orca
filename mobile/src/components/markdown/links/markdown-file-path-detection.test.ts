import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from '../parsing/mobile-markdown-tree'
import { routeMarkdownHref } from './markdown-href-routing'
import {
  detectFilePathSegments,
  isFilePathCodeSpan,
  resolveFilePathCodeSpan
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

  it('links bare file:// URIs while leaving non-file URLs and invalid file URIs plain', () => {
    const noticeMock = 'file:///home/brennan/orca-qa/consent-reland/notice-mock/mock.html'
    expect(linkedPaths(`Open ${noticeMock} to review`)).toEqual([
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html'
    ])
    expect(linkedPaths(`See (${noticeMock}).`)).toEqual([
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html'
    ])
    expect(linkedPaths(`Check ${noticeMock}:42:7 and file:///home/brennan/a.ts#L12`)).toEqual([
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html:42:7',
      '/home/brennan/a.ts:12'
    ])
    expect(
      linkedPaths('Windows file:///C:/Users/me/mock.html and file:///home/me/my%20file.html')
    ).toEqual(['C:/Users/me/mock.html', '/home/me/my file.html'])
    expect(linkedPaths(`Compare ${noticeMock} with src/app.ts`)).toEqual([
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html',
      'src/app.ts'
    ])
    expect(
      linkedPaths(
        'Ignore file:/// file:///home/brennan/ file://remote.example/etc/passwd https://example.com/mock.html http://localhost:3000/mock.html mailto:a@b.com https://example.com/file:///a/b.html'
      )
    ).toEqual([])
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

  it('resolves file:// inline code spans and routes explicit file:// markdown links', () => {
    const noticeMock = 'file:///home/brennan/orca-qa/consent-reland/notice-mock/mock.html'
    expect(isFilePathCodeSpan(noticeMock)).toBe(true)
    expect(resolveFilePathCodeSpan(noticeMock)).toBe(
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html'
    )
    expect(resolveFilePathCodeSpan(`${noticeMock}#L12`)).toBe(
      '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html:12'
    )
    for (const invalid of [
      'file:///',
      'file:///home/brennan/',
      'file://remote.example/etc/passwd',
      'https://example.com/mock.html'
    ]) {
      expect(resolveFilePathCodeSpan(invalid)).toBeNull()
      expect(isFilePathCodeSpan(invalid)).toBe(false)
    }

    const tree = parseMobileMarkdownTree(`[Notice mock](${noticeMock}) and <${noticeMock}>`, false)
    const paragraph = tree.children[0]
    expect(paragraph?.type).toBe('paragraph')
    const hrefs =
      paragraph?.type === 'paragraph'
        ? paragraph.children.flatMap((child) => (child.type === 'link' ? [child.url] : []))
        : []
    expect(hrefs).toEqual([noticeMock, noticeMock])
    expect(hrefs.map(routeMarkdownHref)).toEqual([
      { kind: 'file', pathText: '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html' },
      { kind: 'file', pathText: '/home/brennan/orca-qa/consent-reland/notice-mock/mock.html' }
    ])
  })
})
