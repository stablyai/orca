// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function withEditor<T>(source: string, run: (editor: Editor) => T): T {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    return run(editor)
  } finally {
    editor.destroy()
  }
}

function roundTrip(markdown: string): string {
  return withEditor(markdown, (editor) => editor.getMarkdown().trimEnd())
}

describe('blocks inside ordered list items', () => {
  const item = 'orderedList>listItem>'
  const task = `${item}taskList>taskItem>`

  /** Every text block as "ancestors>type: text", in document order. */
  function outline(source: string): string[] {
    return withEditor(source, (editor) => {
      const blocks: string[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock) {
          const $inside = editor.state.doc.resolve(pos + 1)
          const path = Array.from(
            { length: $inside.depth },
            (_, depth) => $inside.node(depth + 1).type.name
          )
          blocks.push(`${path.join('>')}: ${node.textContent}`)
        }
      })
      return blocks
    })
  }

  function expectStableOutline(markdown: string, expected: string[]): void {
    expect(outline(markdown)).toEqual(expected)
    withEditor(markdown, (editor) => editor.state.doc.check())
    const once = roundTrip(markdown)
    expect(outline(once)).toEqual(expected)
    expect(roundTrip(once)).toBe(once)
  }

  it.each([
    ['a fence after prose', '1. a\n   ```\n   x\n     y\n   ```', 'x\n  y'],
    ['a fence after a blank line', '10. a\n\n    ```\n    x\n      y\n    ```', 'x\n  y'],
    ['a fence one column too deep', '1. a\n    ```\n    x\n      y\n    ```', 'x\n  y'],
    ['a wide marker gap', '1.  a\n    ```\n    x\n      y\n    ```', 'x\n  y'],
    ['a right-aligned marker', ' 9. a\n    ```\n    x\n      y\n    ```', 'x\n  y'],
    ['code deeper than its fence', '1. a\n   ```\n     x\n      y\n   ```', '  x\n   y']
  ])('keeps the code of %s', (_name, markdown, code) => {
    expectStableOutline(markdown, [`${item}paragraph: a`, `${item}codeBlock: ${code}`])
  })

  it.each([
    [
      'prose at mixed indents',
      '1. a\n b\n     c\n\n    d\n\n    e',
      [`${item}paragraph: a\nb\nc`, `${item}paragraph: d`, `${item}paragraph: e`]
    ],
    [
      'text shallower than the fence before it',
      '1. a\n   ```\n   x\n   ```\n b',
      [`${item}paragraph: a`, `${item}codeBlock: x`, `${item}paragraph: b`]
    ],
    [
      'parent bullets after a nested fence',
      '1. a\n   - b\n     1. c\n        ```\n        x\n        ```\n   - d\n\n     e\n   - f\n2. g',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}bulletList>listItem>${item}paragraph: c`,
        `${item}bulletList>listItem>${item}codeBlock: x`,
        `${item}bulletList>listItem>paragraph: d`,
        `${item}bulletList>listItem>paragraph: e`,
        `${item}bulletList>listItem>paragraph: f`,
        `${item}paragraph: g`
      ]
    ],
    [
      'a parent bullet after nested bullets',
      '1. a\n   1. b\n      - x\n      - y\n   - z\n2. c',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}bulletList>listItem>paragraph: x`,
        `${item}${item}bulletList>listItem>paragraph: y`,
        `${item}bulletList>listItem>paragraph: z`,
        `${item}paragraph: c`
      ]
    ],
    [
      'a child of a shallower sibling followed by another sibling',
      '1. a\n      1. b\n   2. c\n      1. d\n    3. e',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}paragraph: c`,
        `${item}${item}${item}paragraph: d`,
        `${item}${item}paragraph: e`
      ]
    ],
    [
      'parent text after a nested fence',
      '10. a\n    10. b\n        ```\n        x\n        ```\n\n    c',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}codeBlock: x`,
        `${item}paragraph: c`
      ]
    ],
    [
      'text after nested steps and steps inside a nested bullet',
      '1. Build the app\n   1. Install packages\n   2. Run the build\n\n   Wait for the build to finish.\n2. Test the app\n   - On macOS\n     1. Open the DMG\n     2. Launch the app\n   - On Windows\n3. Publish the release',
      [
        `${item}paragraph: Build the app`,
        `${item}${item}paragraph: Install packages`,
        `${item}${item}paragraph: Run the build`,
        `${item}paragraph: Wait for the build to finish.`,
        `${item}paragraph: Test the app`,
        `${item}bulletList>listItem>paragraph: On macOS`,
        `${item}bulletList>listItem>${item}paragraph: Open the DMG`,
        `${item}bulletList>listItem>${item}paragraph: Launch the app`,
        `${item}bulletList>listItem>paragraph: On Windows`,
        `${item}paragraph: Publish the release`
      ]
    ],
    [
      'blocks of nested items indented two spaces per level',
      '1. a\n  1. b\n    1. c\n      - d\n    2. e\n  2. f\n2. g',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}${item}paragraph: c`,
        `${item}${item}${item}bulletList>listItem>paragraph: d`,
        `${item}${item}${item}paragraph: e`,
        `${item}${item}paragraph: f`,
        `${item}paragraph: g`
      ]
    ],
    [
      'a bullet beside a nested item under a wide marker',
      '100. a\n  1. b\n  - c\n101. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}bulletList>listItem>paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'ordered steps inside a nested task item',
      '1. a\n   - [ ] b\n     1. c\n     2. d\n   - [ ] e\n2. f',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}${item}paragraph: c`,
        `${task}${item}paragraph: d`,
        `${task}paragraph: e`,
        `${item}paragraph: f`
      ]
    ],
    [
      'ordered steps inside double-nested bullets at the outer bullet column',
      '1. a\n   - b\n     - c\n     1. d\n     2. e\n   - f',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}bulletList>listItem>bulletList>listItem>paragraph: c`,
        `${item}bulletList>listItem>${item}paragraph: d`,
        `${item}bulletList>listItem>${item}paragraph: e`,
        `${item}bulletList>listItem>paragraph: f`
      ]
    ],
    [
      'parent text after a closed fence in a nested item without a blank line',
      '1. a\n   1. b\n      ```\n      x\n      ```\n   after',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}codeBlock: x`,
        `${item}paragraph: after`
      ]
    ],
    [
      'parent text followed by another nested ordered list in order',
      '1. a\n   1. b\n\n   mid\n\n   1. c\n2. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}paragraph: mid`,
        `${item}${item}paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'steps after text and after a quote in a task that start at 2 or with an empty step',
      '1. a\n   - [ ] b\n     1. c\n\n     note\n\n     2. d\n   - [ ] e\n\n     > q\n\n     3. f\n\n     more\n\n     1.\n     2. h\n2. g',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}${item}paragraph: c`,
        `${task}paragraph: note`,
        `${task}${item}paragraph: d`,
        `${task}paragraph: e`,
        `${task}blockquote>paragraph: q`,
        `${task}${item}paragraph: f`,
        `${task}paragraph: more`,
        `${task}${item}paragraph: `,
        `${task}${item}paragraph: h`,
        `${item}paragraph: g`
      ]
    ],
    [
      'an ordered marker inside a fenced code block inside an ordered item',
      '1. a\n   ```md\n   2. not an item\n   ```\n2. b',
      [`${item}paragraph: a`, `${item}codeBlock: 2. not an item`, `${item}paragraph: b`]
    ],
    [
      'a tab-indented sibling after a space-indented nested item',
      '1. a\n   1. b\n\t2. c\n2. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'a four-space sibling after a tab-indented nested item',
      '1. a\n\t1. b\n    2. c\n2. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'a double-tab nested item under a space-indented item',
      '1. a\n   1. b\n\t\t1. c\n2. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}${item}paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'a two-space child after a right-aligned sibling',
      '1. a\n    9. b\n   10. c\n     1. d\n2. e',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}paragraph: c`,
        `${item}${item}${item}paragraph: d`,
        `${item}paragraph: e`
      ]
    ],
    [
      'lazy continuation of a blockquote inside a nested item',
      '1. a\n   1. b\n      > q\n   text\n2. end',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}blockquote>paragraph: q\ntext`,
        `${item}paragraph: end`
      ]
    ],
    [
      'text after a heading and a task one column too deep',
      '1. a\n\n    ### b\n    - [ ] c\n\n    words',
      [`${item}paragraph: a`, `${item}heading: b`, `${task}paragraph: c`, `${item}paragraph: words`]
    ],
    [
      'a task with code after a deeper fence',
      '1. a\n    ```\n    x\n    ```\n   - [ ] b\n     ```\n     words\n     ```',
      [
        `${item}paragraph: a`,
        `${item}codeBlock: x`,
        `${task}paragraph: b`,
        `${task}codeBlock: words`
      ]
    ],
    [
      'a task after an unclosed fence',
      '1. a\n   - [ ] b\n   ```\n   x\n   - [ ] c',
      [`${item}paragraph: a`, `${task}paragraph: b`, `${item}codeBlock: x\n- [ ] c`]
    ],
    [
      'a task with its own fence after an unclosed fence',
      '1. a\n   - [ ] b\n     ```\n     x\n   - [ ] c\n     ```\n     y\n     ```',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}codeBlock: x`,
        `${task}paragraph: c`,
        `${task}codeBlock: y`
      ]
    ],
    [
      'lazy text after tasks separated by a blank line',
      '1. a\n   - [ ] b\n\n   - [ ] c\n   lazy',
      [`${item}paragraph: a`, `${task}paragraph: b`, `${task}paragraph: c\nlazy`]
    ],
    [
      'text after a task and a blank line',
      '10. a\n    - [ ] b\n    - [x] c\n\n    text',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}paragraph: c`,
        `${item}paragraph: text`
      ]
    ],
    [
      'a plain bullet beside a task',
      '1. Setup\n\t- [ ] clone\n\t- plain\n2. Done',
      [
        `${item}paragraph: Setup`,
        `${task}paragraph: clone`,
        `${item}bulletList>listItem>paragraph: plain`,
        `${item}paragraph: Done`
      ]
    ],
    [
      'a fence beside a task after a blank line',
      '1. Setup\n\t- [ ] clone\n\n\t```sh\n\tnpm i\n\t```\n2. Done',
      [
        `${item}paragraph: Setup`,
        `${task}paragraph: clone`,
        `${item}codeBlock: npm i`,
        `${item}paragraph: Done`
      ]
    ],
    [
      'text of a tab-indented task',
      '1. a\n\n\tintro\n\n\t- [ ] b\n\n\t\twords here\n2. c',
      [
        `${item}paragraph: a`,
        `${item}paragraph: intro`,
        `${task}paragraph: b`,
        `${task}paragraph: words here`,
        `${item}paragraph: c`
      ]
    ],
    [
      'tab-indented bullets around nested code',
      '1. a\n\t- b\n\t\t```\n\t\tx\n\t\t```\n\t- c\n\t- d\n2. e',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}bulletList>listItem>codeBlock: x`,
        `${item}bulletList>listItem>paragraph: c`,
        `${item}bulletList>listItem>paragraph: d`,
        `${item}paragraph: e`
      ]
    ],
    [
      'a tab inside tab-indented code',
      '1. a\n\t```\n\tx\n\t\ty\n\t```\n2. b',
      [`${item}paragraph: a`, `${item}codeBlock: x\n\ty`, `${item}paragraph: b`]
    ],
    [
      'ideographic spaces before text',
      '1. a\n\n   b\n\n   \u3000\u3000c\n2. d',
      [
        `${item}paragraph: a`,
        `${item}paragraph: b`,
        `${item}paragraph: \u3000\u3000c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'a fence on the marker line',
      '1. ```py\n   def f():\n       return 1\n   ```\n2. a',
      [`${item}paragraph: `, `${item}codeBlock: def f():\n    return 1`, `${item}paragraph: a`]
    ],
    [
      'a fence after a marker and a tab',
      '1.\t```py\n\tdef f():\n\t\treturn 1\n\t```\n2. a',
      [`${item}paragraph: `, `${item}codeBlock: def f():\n\treturn 1`, `${item}paragraph: a`]
    ],
    [
      'a task after a fence that opens a tab-nested item',
      '1. a\n\t1. ```sh\n\t\tnpm i\n\t\t```\n\n\t\t- [ ] b\n\t2. c',
      [
        `${item}paragraph: a`,
        `${item}orderedList>listItem>paragraph: `,
        `${item}orderedList>listItem>codeBlock:  npm i`,
        `${item}orderedList>listItem>taskList>taskItem>paragraph: b`,
        `${item}orderedList>listItem>paragraph: c`
      ]
    ],
    [
      'an unindented quote after the last item',
      '1. a\n2. b\n> q',
      [`${item}paragraph: a`, `${item}paragraph: b`, 'blockquote>paragraph: q']
    ],
    [
      'an item after an unindented quote',
      '1. a\n> q\nlazy\n2. b',
      [`${item}paragraph: a`, `${item}blockquote>paragraph: q\nlazy`, `${item}paragraph: b`]
    ],
    [
      'an indented quote after the last item',
      '1. a\n   > q',
      [`${item}paragraph: a`, `${item}blockquote>paragraph: q`]
    ]
  ])('keeps %s in place', (_name, markdown, expected) => {
    expectStableOutline(markdown, expected)
  })

  it.each(['# h', '> q', '- b\n     - c', '---', '$$\n   x\n   $$'])(
    'keeps %j after a task and a blank line stable over two saves',
    (block) => {
      const once = roundTrip(`1. a\n   - [ ] one\n\n   ${block}`)
      expect(roundTrip(once)).toBe(once)
    }
  )

  it('keeps a triple-backtick span in the nested paragraph with its marks', () => {
    const source = '1. a\n   1. **b**\n   ```code```\n2. c'
    for (const markdown of [source, roundTrip(source)]) {
      withEditor(markdown, (editor) => {
        const nested = editor.state.doc.child(0).child(0).child(1).child(0).child(0)
        expect(nested.textContent).toBe('b\ncode')
        expect(nested.firstChild?.marks.map((mark) => mark.type.name)).toEqual(['bold'])
        expect(nested.lastChild?.marks.map((mark) => mark.type.name)).toEqual(['code'])
      })
    }
  })

  it('writes untouched code lines at their file indent after an edit in the block', () => {
    const markdown = '10. one\n\n    ```js\n    a\n    b\n    ```\n11. two'
    const saved = withEditor(markdown, (editor) => {
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'codeBlock') {
          editor.view.dispatch(editor.state.tr.insertText('Q', pos + 1))
        }
      })
      return editor.getMarkdown()
    })
    expect(saved).toContain('    Qa\n    b\n')
  })

  it('keeps links and formatting in the later paragraphs of a step nested under a bullet', () => {
    // As plain text, a document link is saved as an internal marker that nothing can read back.
    const saved = roundTrip('- a\n  1. b\n\n     See [[Setup guide]], **c** and [d](x.md)\n  2. e')
    expect(saved).toContain('     See [[Setup guide]], **c** and [d](x.md)\n  2. e')
  })

  it('saves a step added with Enter under a bullet-nested ordered list at the same level', () => {
    const markdown = [
      '1. Build the app',
      '   1. Install packages',
      '   2. Run the build',
      '',
      '   Wait for the build to finish.',
      '2. Test the app',
      '   - On macOS',
      '     1. Open the DMG',
      '     2. Launch the app',
      '   - On Windows',
      '3. Publish the release'
    ].join('\n')
    const saved = withEditor(markdown, (editor) => {
      let launchEnd = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === 'Launch the app') {
          launchEnd = pos + node.nodeSize - 1
        }
      })
      editor.commands.setTextSelection(launchEnd)
      editor.commands.splitListItem('listItem')
      editor.commands.insertContent('Sign in')
      return editor.getMarkdown().trimEnd()
    })
    expect(saved).toBe(
      [
        '1. Build the app',
        '   1. Install packages',
        '   2. Run the build',
        '',
        '   Wait for the build to finish.',
        '2. Test the app',
        '   - On macOS',
        '     1. Open the DMG',
        '     2. Launch the app',
        '     3. Sign in',
        '   - On Windows',
        '3. Publish the release'
      ].join('\n')
    )
  })
})
