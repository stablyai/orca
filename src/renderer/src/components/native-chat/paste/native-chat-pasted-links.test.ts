// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { linkedSelectionText, withPastedLinks } from './native-chat-pasted-links'

it('keeps each link on its own occurrence of a repeated label', () => {
  expect(
    withPastedLinks(
      '请看文档或 文档',
      '请看<a href="https://example.org/a">文档</a>或 <a href="https://example.org/b">文档</a>'
    )
  ).toBe('请看[文档](https://example.org/a)或 [文档](https://example.org/b)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      'Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('accounts for list markers and hidden text when locating repeated labels', () => {
  expect(
    withPastedLinks(
      '1. Read docs\n2. docs',
      '<ol><li>Read docs</li><li><a href="https://example.org/new">docs</a></li></ol>'
    )
  ).toBe('1. Read docs\n2. [docs](https://example.org/new)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      '<span style="display:none">Copy</span>Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('falls back to the first whole-word match when the clipboard formats disagree', () => {
  expect(
    withPastedLinks(
      'Read docs then docs',
      '<button>Copy</button>Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read [docs](https://example.org/new) then docs')
})

it('keeps exact offsets when the formats only disagree after the last link', () => {
  expect(
    withPastedLinks(
      'Read docs then docs',
      'Read docs then <a href="https://example.org/new">docs</a><button>Copy</button>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('restores file:// and Orca internal file hrefs across raw and origin-prefixed clipboard HTML', () => {
  expect(
    withPastedLinks(
      'Open notes.md and win.ts',
      'Open <a href="file:///Users/gzy/my%20docs/notes%20(1).md#L12C3">notes.md</a> and <a href="file:///C:/Users/gzy/win.ts#L5">win.ts</a>'
    )
  ).toBe(
    'Open [notes.md](file:///Users/gzy/my%20docs/notes%20%281%29.md#L12C3) and [win.ts](file:///C:/Users/gzy/win.ts#L5)'
  )

  expect(
    withPastedLinks(
      'See foo.ts and bar.md',
      'See <a href="#orca-native-chat-file=%2FUsers%2Fgzy%2Fmy%20repo%2Ffoo%20(1).ts%3A10%3A2">foo.ts</a> and <a href="http://localhost:5173/index.html#orca-native-chat-file=src%2Fmy%20bar.md%3A7">bar.md</a>'
    )
  ).toBe(
    'See [foo.ts](file:///Users/gzy/my%20repo/foo%20%281%29.ts#L10C2) and [bar.md](src/my%20bar.md#L7)'
  )

  expect(
    withPastedLinks(
      'Check issue#1.md',
      'Check <a href="file:///Applications/Orca.app/Contents/Resources/app.asar/out/renderer/index.html#orca-native-chat-file-path=%2FUsers%2Fgzy%2Fissue%231.md">issue#1.md</a>'
    )
  ).toBe('Check [issue#1.md](file:///Users/gzy/issue%231.md)')
})

it('restores bot item links and rejects unsafe protocols', () => {
  expect(
    withPastedLinks(
      'Done: Release checklist and bad and sneaky',
      'Done: <a role="link" data-orca-bot-item="207">Release checklist</a> and <a href="javascript:alert(1)">bad</a> and <a href="#orca-native-chat-file=javascript%3Aalert(1)">sneaky</a>'
    )
  ).toBe('Done: [Release checklist](item:207) and bad and sneaky')

  expect(linkedSelectionText('notes (1)', 'file:///Users/gzy/notes%20(1).md#L9')).toBe(
    '[notes (1)](file:///Users/gzy/notes%20%281%29.md#L9)'
  )
  expect(linkedSelectionText('bad', 'javascript:alert(1)')).toBeNull()
})
