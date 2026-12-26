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
      'parent text between nested numbered lists',
      '1. a\n   1. b\n   2. c\n\n      d\n\n   e\n\n   3. f\n2. g',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}paragraph: c`,
        `${item}${item}paragraph: d`,
        `${item}paragraph: e`,
        `${item}${item}paragraph: f`,
        `${item}paragraph: g`
      ]
    ],
    [
      'text of each level below three numbered levels',
      '1. a\n   1. b\n      1. c\n\n      d\n\n   e',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}${item}paragraph: c`,
        `${item}${item}paragraph: d`,
        `${item}paragraph: e`
      ]
    ],
    [
      'a parent fence and quote after nested numbers',
      '1. a\n   1. b\n\n   ```\n   x\n\n     y\n   ```\n2. c\n   1. d\n   > e',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}codeBlock: x\n\n  y`,
        `${item}paragraph: c`,
        `${item}${item}paragraph: d`,
        `${item}blockquote>paragraph: e`
      ]
    ],
    [
      'parent text after tab-indented numbers',
      '1. a\n\t1. b\n\n\tc\n2. d',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}paragraph: c`,
        `${item}paragraph: d`
      ]
    ],
    [
      'lazy text directly below a nested number',
      '1. a\n   1. b\n   c',
      [`${item}paragraph: a`, `${item}${item}paragraph: b\nc`]
    ],
    [
      'under-indented code in a nested fence',
      '1. a\n   1. b\n      ```\n      x\n\n   y\n      ```',
      [`${item}paragraph: a`, `${item}${item}paragraph: b`, `${item}${item}codeBlock: x\n\ny`]
    ],
    [
      'a fence on a marker line left of tab-indented text',
      '1. a\n\t\t1. b\n      1. ```\n         x\n         ```',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}${item}paragraph: `,
        `${item}${item}${item}codeBlock: x`
      ]
    ],
    [
      'numbers inside a nested bullet',
      '1. a\n   - b\n     1. c\n     2. d\n   - e\n\n   f\n2. g',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}bulletList>listItem>${item}paragraph: c`,
        `${item}bulletList>listItem>${item}paragraph: d`,
        `${item}bulletList>listItem>paragraph: e`,
        `${item}paragraph: f`,
        `${item}paragraph: g`
      ]
    ],
    [
      'numbers that start on a nested bullet and own a fence',
      '1. a\n   - 1. b\n     2. c\n\n        ```sh\n        x\n        y\n        ```\n2. d',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: `,
        `${item}bulletList>listItem>${item}paragraph: b`,
        `${item}bulletList>listItem>${item}paragraph: c`,
        `${item}bulletList>listItem>${item}codeBlock: x\ny`,
        `${item}paragraph: d`
      ]
    ],
    [
      'numbers inside a nested task',
      '1. a\n   - [ ] b\n     1. c\n   - [x] d',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}${item}paragraph: c`,
        `${task}paragraph: d`
      ]
    ],
    [
      'numbers that start on a bullet below a task',
      '- [ ] a\n  - 1. b\n    2. c',
      [
        'taskList>taskItem>paragraph: a',
        'taskList>taskItem>bulletList>listItem>paragraph: ',
        `taskList>taskItem>bulletList>listItem>${item}paragraph: b`,
        `taskList>taskItem>bulletList>listItem>${item}paragraph: c`
      ]
    ],
    [
      'a tab-nested task and text left of its parent task text',
      '- [ ] a\n\t- [ ] b\n\n tail',
      [
        'taskList>taskItem>paragraph: a',
        'taskList>taskItem>taskList>taskItem>paragraph: b',
        'taskList>taskItem>paragraph: tail'
      ]
    ],
    [
      'inline formatting below a number inside a nested bullet',
      '1. a\n   - b\n     1. c\n\n        **d** `e`\n2. f',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}bulletList>listItem>${item}paragraph: c`,
        `${item}bulletList>listItem>${item}paragraph: d e`,
        `${item}paragraph: f`
      ]
    ],
    [
      'blocks below two-space nested numbers',
      '1. a\n  1. b\n    - c\n    - d\n  2. e\n    ```\n    x\n    ```\n2. f',
      [
        `${item}paragraph: a`,
        `${item}${item}paragraph: b`,
        `${item}${item}bulletList>listItem>paragraph: c`,
        `${item}${item}bulletList>listItem>paragraph: d`,
        `${item}${item}paragraph: e`,
        `${item}${item}codeBlock: x`,
        `${item}paragraph: f`
      ]
    ],
    [
      'numbers that resume after text inside a task',
      '1. a\n   - [ ] b\n     1. c\n\n     d\n\n     2. e',
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}${item}paragraph: c`,
        `${task}paragraph: d`,
        `${task}${item}paragraph: e`
      ]
    ],
    [
      'numbers beside a nested bullet',
      '1. a\n   - b\n   1. c',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>paragraph: b`,
        `${item}${item}paragraph: c`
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
      [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${task}paragraph: c`,
        `${task}paragraph: lazy`
      ]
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
})
