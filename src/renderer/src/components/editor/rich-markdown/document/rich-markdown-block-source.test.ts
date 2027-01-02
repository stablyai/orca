// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems, normalizeSoftBreaks } from '../schema/rich-markdown-normalize'
import { getRichMarkdownCommentBlocks } from '../review/rich-markdown-comment-blocks'
import {
  getRichMarkdownAnnotationHighlightRangesForComment,
  getRichMarkdownAnnotationTargetForAnchor
} from '../review/rich-markdown-review-annotations'
import {
  createRichMarkdownEditorConfig,
  type EditorConfigParams
} from '../instance/rich-markdown-editor-config'
import { mergeRichMarkdownSource } from './rich-markdown-block-source'
import { setRichMarkdownCommittedSource } from './rich-markdown-source-blocks'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { commitRichMarkdownSerialization } from './rich-markdown-serialization-commit'

function createEditor(source: string, element: HTMLElement | null = null): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  return editor
}

function roundTrip(markdown: string): string {
  const editor = createEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function appendToText(editor: Editor, text: string, suffix: string): void {
  let position = -1
  editor.state.doc.descendants((node, offset) => {
    if (position === -1 && node.isText && node.text === text) {
      position = offset + text.length
    }
    return position === -1
  })
  editor.view.dispatch(editor.state.tr.insertText(suffix, position))
}

it.each([
  ['LF', '\n'],
  ['CRLF', '\r\n']
])(
  'keeps neighboring bullet lists separate across a save after typing a space with %s',
  (_, eol) => {
    const source = ['- Eggs', '- Milk', '', '* Call Sam', ''].join(eol)
    const editor = createEditor(source)
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }

      appendToText(editor, 'Call Sam', ' ')
      const afterSpace = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
      appendToText(editor, 'Call Sam ', 'today')
      const afterWord = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown

      expect(afterSpace).toBe(['- Eggs', '- Milk', '', '* Call Sam ', ''].join(eol))
      expect(afterWord).toBe(['- Eggs', '- Milk', '', '* Call Sam today', ''].join(eol))
    } finally {
      editor.destroy()
    }
  }
)

it.each([
  [
    'a blank line',
    ['* Open **File** > **Settings** and check:', '', '  * The _region_', '', '* Save', ''],
    ' and check:'
  ],
  [
    'a cell the table has no column for',
    [
      '| Prop | Type |',
      '| --- | --- |',
      '| on | () => void |',
      '| size | small | How large it is |',
      ''
    ],
    'small'
  ],
  [
    'such a cell in a file too long for one merge',
    [
      '| Prop | Type |',
      '| --- | --- |',
      '| size | small | How large it is |',
      '',
      'word '.repeat(10_000).trim(),
      ''
    ],
    'small'
  ]
])('adds only the word that is typed in front of %s', (_, lines, text) => {
  const source = lines.join('\n')
  const editor = createEditor(source)
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }

    appendToText(editor, text, ' new')

    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      source.replace(text, `${text} new`)
    )
  } finally {
    editor.destroy()
  }
})

it('preserves list boundaries after a nested fence containing literal Markdown', () => {
  const firstList = ['- ```md', '  > ```', '  - literal code ', '  ```', '- Milk', '']
  const source = [...firstList, '* Call Sam', ''].join('\n')
  const editor = createEditor(source)
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }

    appendToText(editor, 'Call Sam', ' ')
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      [...firstList, '* Call Sam ', ''].join('\n')
    )
    appendToText(editor, 'Call Sam ', 'today')
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      [...firstList, '* Call Sam today', ''].join('\n')
    )
  } finally {
    editor.destroy()
  }
})

it('gives back the bytes of the file, also after a reload, when deleting everything is undone', () => {
  const loaded = 'Title\r\n=====\r\n\r\n* one\r\n    * nested\r\n\r\nEnd.\r\n'
  const editor = createEditor(loaded, document.createElement('div'))
  try {
    const refs = {
      originalSourceRef: { current: loaded },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: loaded }
    }
    for (const source of [loaded, loaded.replaceAll('*', '+')]) {
      refs.originalSourceRef.current = source
      editor.chain().selectAll().deleteSelection().run()
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe('\r\n')
      editor.commands.undo()
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(source)
    }
  } finally {
    editor.destroy()
  }
})

const sections = Array.from(
  { length: 600 },
  (_, index) =>
    `## Section ${index}\n\nParagraph ${index} has enough filler text to push this file past fifty thousand characters.\n`
)

function createBigSource(head: string[], tail: string[] = []): string {
  return [
    '# Big doc',
    '',
    'Intro paragraph.',
    '',
    '* one',
    '* two',
    '',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    ...head,
    ...sections,
    ...tail
  ].join('\n')
}

function createCommitRefs(editor: Editor, source: string) {
  const refs = {
    originalSourceRef: { current: source },
    baseCanonicalRef: { current: editor.getMarkdown() },
    lastCommittedMarkdownRef: { current: source }
  }
  expect(refs.baseCanonicalRef.current.length).toBeGreaterThan(50_000)
  return refs
}

const MULTILINE_HTML = ['<div align="center">', '  <strong>Centered</strong>', '</div>', '']

it('parses and serializes CRLF multi-line HTML like LF', () => {
  const lf = ['Intro.', '', ...MULTILINE_HTML, 'Outro.', ''].join('\n')
  const crlf = lf.replaceAll('\n', '\r\n')
  const lfEditor = createEditor(lf)
  const crlfEditor = createEditor(crlf)
  try {
    expect(crlfEditor.state.doc.toJSON()).toEqual(lfEditor.state.doc.toJSON())
    expect(crlfEditor.getMarkdown()).toBe(lfEditor.getMarkdown())
  } finally {
    lfEditor.destroy()
    crlfEditor.destroy()
  }
})

it.each([
  ['LF', '\n'],
  ['CRLF', '\r\n']
])(
  'keeps untouched %s source around multi-line HTML blocks beyond the character-level cap',
  (_, eol) => {
    const source = createBigSource(MULTILINE_HTML).replaceAll('\n', eol)
    const editor = createEditor(source)
    try {
      const refs = createCommitRefs(editor, source)

      appendToText(editor, 'Intro paragraph.', 'XYZ')
      const outside = source.replace('Intro paragraph.', 'Intro paragraph.XYZ')
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(outside)

      appendToText(editor, 'Centered', '!')
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        outside.replace('Centered</strong>', 'Centered!</strong>')
      )
    } finally {
      editor.destroy()
    }
  }
)

it('keeps untouched source when typing takes a file with a tag in a toggle title past the cap', () => {
  const head =
    'Intro.\n\n* one\n* two\n\n<details>\n<summary>Fix `Array<string>`</summary>\n\nBody\n\n</details>\n\n'
  const source = `${head}${sections.join('\n').slice(0, 49_995 - head.length)}`
  const editor = createEditor(source)
  try {
    expect(editor.getJSON().content?.some(({ type }) => type === 'details')).toBe(true)
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }
    appendToText(editor, 'Intro.', ' Past the cap')
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      source.replace('Intro.', 'Intro. Past the cap')
    )
  } finally {
    editor.destroy()
  }
})

it('keeps other blocks and cell indentation when a table with entity spaces is edited beyond the cap', () => {
  const source = createBigSource([
    'Sizes:',
    '',
    '| Key | Size |',
    '|---|---|',
    '| root | 10&nbsp;kg |',
    '| &nbsp;&nbsp;sub | &emsp;**&nbsp;1** |',
    '',
    '__bold__ &#36;x&#36; foo&#64;ex.com &copy;',
    ''
  ])
  const editor = createEditor(source)
  try {
    const refs = createCommitRefs(editor, source)
    appendToText(editor, 'root', 'X')
    const saved = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
    const [before, after] = source.split(/\| Key[^]*?\*\* \|\n/)
    expect(saved.startsWith(before)).toBe(true)
    expect(saved.endsWith(after)).toBe(true)
    const reopened = createEditor(saved)
    try {
      expect(reopened.state.doc.toJSON()).toEqual(editor.state.doc.toJSON())
    } finally {
      reopened.destroy()
    }
  } finally {
    editor.destroy()
  }
})

it('changes only the edited row of a table that is longer than one merge', () => {
  const rows = Array.from({ length: 1_400 }, (_, id) => `| ${id} | Export -> my_file | [ ] open |`)
  const source = ['| id | step | state |', '|---|---|---|', ...rows, ''].join('\r\n')
  const editor = createEditor(source)
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }

    appendToText(editor, '7', ' and a wider cell')

    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      source.replace('| 7 |', '| 7 and a wider cell |')
    )
  } finally {
    editor.destroy()
  }
})

it('parses and round-trips list-nested tilde code fences like backtick fences', () => {
  const backtickSource = [
    '- item',
    '',
    '    ```ts',
    '    const a = 1',
    '      const b = 2',
    '    ```',
    ''
  ].join('\n')
  const tildeSource = [
    '- item',
    '',
    '    ~~~ts',
    '    const a = 1',
    '      const b = 2',
    '    ~~~',
    ''
  ].join('\n')

  const backtickEditor = createEditor(backtickSource)
  const tildeEditor = createEditor(tildeSource)
  try {
    expect(tildeEditor.state.doc.toJSON()).toEqual(backtickEditor.state.doc.toJSON())
    expect(tildeEditor.getMarkdown()).toBe(backtickEditor.getMarkdown())
  } finally {
    backtickEditor.destroy()
    tildeEditor.destroy()
  }
})

it.each([
  ['at the end of the file', 'last words', 'last words', { type: 'hardBreak' }, 'last words'],
  ['before a word', 'last ', 'last words', { type: 'hardBreak' }, 'last   \nwords'],
  [
    'before a word of a list',
    'first ',
    '* first item',
    { type: 'hardBreak' },
    '* first   \n  item'
  ],
  ['at the end of a heading', 'Setext', 'Setext', { type: 'text', text: ' ' }, 'Setext ']
])(
  'keeps every other line when whitespace that Markdown cannot hold is typed %s',
  (_, before, line, typed, savedLine) => {
    const source = createBigSource(['Setext', '======', ''], ['* first item', '', 'last words', ''])
    const editor = createEditor(source)
    try {
      const refs = createCommitRefs(editor, source)
      let position = -1
      editor.state.doc.descendants((node, offset) => {
        if (node.text?.startsWith(before)) {
          position = offset + before.length
        }
      })
      editor.commands.insertContentAt(position, typed)
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        source.replace(line, savedLine)
      )
    } finally {
      editor.destroy()
    }
  }
)

function endOfText(editor: Editor, text: string): number {
  let end = -1
  editor.state.doc.descendants((node, position) => {
    if (node.isTextblock && node.textContent === text) {
      end = position + 1 + node.content.size
    }
  })
  return end
}

function deleteLine(editor: Editor, text: string): void {
  const end = endOfText(editor, text)
  editor.commands.deleteRange({ from: end - text.length - 1, to: end + 1 })
}

function addItemAfter(editor: Editor, text: string, itemType: string): void {
  editor.chain().setTextSelection(endOfText(editor, text)).splitListItem(itemType).run()
  editor.commands.insertContent('NEW')
}

const REPORT = [
  'Browser: Firefox',
  'Error: profile[0].first_name',
  '',
  '<!-- List the steps',
  'to reproduce -->',
  '',
  '1. ```bash',
  '   curl -X POST https://example.com/v1 \\',
  '     -d @profile.json',
  '   ```',
  '2. Look at the answer',
  ''
].join('\r\n')

it.each<[string, string, (editor: Editor) => void, string]>([
  [
    'every line but the edited one',
    REPORT,
    (editor) => editor.commands.insertContentAt(1, 'My '),
    `My ${REPORT}`
  ],
  [
    'the blank line after a paragraph whose last line is deleted',
    'Browser: Firefox\nOS: Linux\nVersion: 1\n\nIt crashes when I click.\n',
    (editor) => deleteLine(editor, 'Version: 1'),
    'Browser: Firefox\nOS: Linux\n\nIt crashes when I click.\n'
  ],
  [
    'the blank line inside a quote',
    '> A\n> B\n>\n> C\n',
    (editor) => deleteLine(editor, 'B'),
    '> A\n>\n> C\n'
  ],
  [
    'the marker of a task list with a new task',
    '* [ ] a\n* [x] b\n',
    (editor) => addItemAfter(editor, 'a', 'taskItem'),
    '* [ ] a\n* [ ] NEW\n* [x] b\n'
  ],
  [
    'the marker of a numbered list with a new item',
    '1) a\n2) b\n3) c',
    (editor) => addItemAfter(editor, 'a', 'listItem'),
    '1) a\n2) NEW\n3) b\n4) c'
  ],
  [
    'the deeper indent of another nested list when an item is added',
    '- alpha\n    - one\n- beta\n  - two\n',
    (editor) => addItemAfter(editor, 'two', 'listItem'),
    '- alpha\n    - one\n- beta\n  - two\n  - NEW\n'
  ],
  [
    'text that becomes a paragraph out of the task above it, where GitHub would join them,',
    '- [ ] a\n- [x] b\n## Notes\nabc\n',
    (editor) => editor.chain().setTextSelection(endOfText(editor, 'Notes')).setParagraph().run(),
    '- [ ] a\n- [x] b\n\nNotes\n\nabc\n'
  ],
  [
    'text of the bullet around a nested task, where GitHub would join it to the task,',
    '* S\n  - [ ] b\n  ## gone\n  note\n',
    (editor) => deleteLine(editor, 'gone'),
    '- S\n  - [ ] b\n\n  note\n'
  ],
  [
    'the formatting of a line below an image tag, where GitHub would show its marks,',
    '<img width="8" src="https://e.com/a.png">\nIt fails\n\n__b__\n',
    (editor) =>
      editor.chain().setTextSelection(endOfText(editor, 'It fails')).toggleBulletList().run(),
    '<img width="8" src="https://e.com/a.png">\n\n- It fails\n\n__b__\n'
  ],
  [
    'issue numbers out of the new bullet above them, where GitHub would join them,',
    'Fixes the crash\n#12\nand more\n\n__b__\n',
    (editor) =>
      editor
        .chain()
        .setTextSelection(endOfText(editor, 'Fixes the crash'))
        .toggleBulletList()
        .run(),
    '- Fixes the crash\n\n#12\nand more\n\n__b__\n'
  ],
  [
    'text out of a new bullet that starts with an issue number, where GitHub would join it,',
    '#12\nand more\n\n__b__\n',
    (editor) => editor.chain().setTextSelection(endOfText(editor, '#12')).toggleBulletList().run(),
    '- #12\n\nand more\n\n__b__\n'
  ],
  [
    'a new quote below a raw HTML tag, where GitHub would show its mark,',
    'Hi\n\n<br/>\nIt fails\n\n__b__\n',
    (editor) =>
      editor.chain().setTextSelection(endOfText(editor, 'It fails')).toggleBlockquote().run(),
    'Hi\n\n<br/>\n\n> It fails\n\n__b__\n'
  ],
  [
    'the code block in a list step without text, where GitHub would end the list,',
    '1. Run\n\n   ```sh\n   npm i\n   ```\n2. Look\n',
    (editor) => {
      const end = endOfText(editor, 'Run')
      editor.commands.deleteRange({ from: end - 3, to: end })
    },
    '1. \n   ```sh\n   npm i\n   ```\n2. Look\n'
  ],
  [
    'an answer in the quote whose text above it becomes a heading, where GitHub would end the quote,',
    '> Title\nanswer\n\n__b__\n',
    (editor) =>
      editor.chain().setTextSelection(endOfText(editor, 'Title')).toggleHeading({ level: 2 }).run(),
    '> ## Title\n>\n> answer\n\n__b__\n'
  ],
  [
    'text in the list step whose line above it becomes a heading, where GitHub would end the list,',
    '1. a\nLogs\nc\n\n__b__\n',
    (editor) =>
      editor.chain().setTextSelection(endOfText(editor, 'Logs')).toggleHeading({ level: 2 }).run(),
    '1. a\n   ## Logs\n\n   c\n\n__b__\n'
  ]
])('keeps %s when an editor that splits lines saves', (_, source, edit, saved) => {
  const editor = createEditor(source.replaceAll('\r\n', '\n'))
  normalizeSoftBreaks(editor)
  edit(editor)
  // A draft restored after a tab change reopens from the editor's own spelling.
  const restored = createEditor(editor.getMarkdown())
  normalizeSoftBreaks(restored)
  try {
    expect(mergeRichMarkdownSource(editor, source)).toBe(saved)
    expect(mergeRichMarkdownSource(restored, source)).toBe(saved)
  } finally {
    editor.destroy()
    restored.destroy()
  }
})

it.each([
  ['LF', '\n'],
  ['CRLF', '\r\n']
])('numbers note blocks by the lines of the %s file, not of the serialized document', (_, eol) => {
  const source = [
    ['', '# Title', 'Right under it.', ''],
    ['Files:', '| A | B |', '|---|---|', '| 1 | 2 |', ''],
    ['Setext', '------', '- one', '', '- two', '', '', ''],
    ['Do this:', '```sh', 'ls', '```', '- note', '- [ ] task', '### Next', ''],
    ['<div align="center">', '  <img src="x.png">', '</div>', ''],
    ['1. first', '', '   > quoted', '', 'Closing words.', '']
  ]
    .flat()
    .join(eol)
  const lines =
    '2-2 3-3 5-5 6-8 10-11 12-14 16-16 18-18 19-21 22-22 23-23 24-24 26-26 27-27 28-28 30-32 34-34'
  const editor = createEditor(source)
  const readLines = (): string =>
    getRichMarkdownCommentBlocks(editor)
      .map(({ startLine, endLine }) => `${startLine}-${endLine}`)
      .join(' ')
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }
    setRichMarkdownCommittedSource(editor, source)
    expect(readLines()).toBe(lines)

    appendToText(editor, 'two', '!')
    const saved = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
    expect(saved).toBe(source.replace('- two', '- two!'))
    expect(readLines()).toBe(lines)
  } finally {
    editor.destroy()
  }
})

it('keeps a note that counts serialized lines on its own occurrence of repeated text', () => {
  const source = '# Title\nSame\n# Same\n'
  const editor = createEditor(source)
  const note = {
    id: 'note',
    worktreeId: 'worktree',
    filePath: 'plan.md',
    source: 'markdown' as const,
    selectedText: 'Same',
    lineNumber: 3,
    body: 'Fix this.',
    createdAt: 1,
    side: 'modified' as const
  }
  const readParent = (countsFileLines?: boolean): string => {
    const [range] = getRichMarkdownAnnotationHighlightRangesForComment(
      editor,
      { ...note, countsFileLines },
      0
    )
    return editor.state.doc.resolve(range.from).parent.type.name
  }
  try {
    setRichMarkdownCommittedSource(editor, source)
    expect(readParent()).toBe('paragraph')
    expect(readParent(true)).toBe('heading')
    // A half-typed note always counts file lines.
    const reopened = getRichMarkdownAnnotationTargetForAnchor(
      editor,
      document.createElement('div'),
      note
    )
    expect(reopened.lineNumber).toBe(3)
  } finally {
    editor.destroy()
  }
})

it('saves text typed before the editor is ready, in order and with the file style kept', () => {
  vi.useFakeTimers()
  const content = '# Notes\n\n* _one_\n*\n* two\n'
  const codec = createRichMarkdownEditorCodec()
  const refs = {
    originalSourceRef: { current: content },
    baseCanonicalRef: { current: '' },
    lastCommittedMarkdownRef: { current: content }
  }
  const saved: string[] = []
  const given: Partial<EditorConfigParams> = {
    ...refs,
    codec,
    content,
    scrollCacheKey: 'notes.md',
    rootRef: { current: null },
    cancelAutoFocusRef: { current: null },
    autoFocusOwnerRef: { current: true },
    typedEmptyOrderedListMarkerRef: { current: false },
    isInitializingRef: { current: true },
    isApplyingProgrammaticUpdateRef: { current: false },
    isEditingLinkRef: { current: false },
    serializeTimerRef: { current: null },
    pendingEditGenerationRef: { current: null },
    onDirtyStateHintRef: { current: () => {} },
    setSlashMenu: () => {},
    setDocLinkMenu: () => {},
    syncAnnotationTarget: () => {},
    flushPendingSerialization: () => {
      saved.push(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown)
      return false
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `given` has all that opening and typing read.
  const params = given as EditorConfigParams
  const editor = new Editor({
    ...createRichMarkdownEditorConfig(() => params, content, {
      ...params,
      sourcePaste: {
        editorProps: { transformPastedText: (text) => text, handleDrop: () => false },
        startPaste: () => {},
        handlePaste: () => false
      }
    }),
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec })
  })
  try {
    editor.view.dispatch(editor.state.tr.insertText('Draft '))
    vi.runAllTimers()
    expect(saved).toEqual(['# Draft Notes\n\n* _one_\n*\n* two\n'])

    editor.view.dispatch(editor.state.tr.insertText('of '))
    vi.runAllTimers()
    expect(saved.at(-1)).toBe('# Draft of Notes\n\n* _one_\n*\n* two\n')
  } finally {
    editor.destroy()
    vi.useRealTimers()
  }
})
