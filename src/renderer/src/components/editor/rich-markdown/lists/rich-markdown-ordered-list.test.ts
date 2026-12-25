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
    ['yaml', '1. a\n   - [x] b\n  ```\n  a:\n   b: 1\n  ```', item, 'a:\n b: 1'],
    ['yaml', '10. a\n    - [x] b\n   ```\n   a:\n    b: 1\n   ```', item, 'a:\n b: 1'],
    ['diff', '1. a\n   - [x] b\n  ```\n   context\n  -old\n  ```', item, ' context\n-old'],
    ['diff', '10. a\n    - [x] b\n   ```\n    context\n   -old\n   ```', item, ' context\n-old'],
    ['blank-line', '1. a\n   - [ ] b\n   ```\n\n   x\n\n   y\n   ```', item, '\nx\n\ny'],
    ['task-like', '1. a\n   - [ ] b\n   ~~~\n   - [ ] x\n\n   y\n   ~~~', item, '- [ ] x\n\ny'],
    ['shallow', '1. a\n   - [ ] b\n     ```\n   npm i\n     ```', task, 'npm i'],
    ['fence-like', '1. a\n   - [ ] b\n   ```\n         ```\n   x\n   ```', item, '      ```\nx']
  ])(
    'keeps %s code whole below a task and the next task a sibling: %j',
    (_name, markdown, parent, code) => {
      const indent = markdown.startsWith('10.') ? '    ' : '   '
      expectStableOutline(`${markdown}\n${indent}- [ ] c`, [
        `${item}paragraph: a`,
        `${task}paragraph: b`,
        `${parent}codeBlock: ${code}`,
        `${task}paragraph: c`
      ])
    }
  )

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
        `${item}${item}paragraph: c`,
        `${item}${item}codeBlock: x`,
        `${item}${item}bulletList>listItem>paragraph: d`,
        `${item}${item}bulletList>listItem>paragraph: e`,
        `${item}${item}bulletList>listItem>paragraph: f`,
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
        `${item}${item}bulletList>listItem>paragraph: z`,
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

  // Not a schema check: a bullet that opens with a fence has no paragraph, in any list.
  it.each([
    [
      'a fence after a bullet that opens with a fence',
      '1. a\n   - ```sh\n     npm i\n     ```\n   ```py\n   if x:\n       run()\n   ```\n2. b',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>codeBlock: npm i`,
        `${item}codeBlock: if x:\n    run()`,
        `${item}paragraph: b`
      ]
    ],
    [
      'a diff after a bullet that opens with a fence',
      '10. a\n    - ```sh\n      npm i\n      ```\n    ```diff\n     same\n    + new\n    ```\n11. b',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>codeBlock: npm i`,
        `${item}codeBlock:  same\n+ new`,
        `${item}paragraph: b`
      ]
    ],
    [
      'a fence after nested bullets that open with a fence',
      '1. a\n   - - ```sh\n       npm i\n       ```\n   ```py\n   if x:\n       run()\n   ```\n2. b',
      [
        `${item}paragraph: a`,
        `${item}bulletList>listItem>bulletList>listItem>codeBlock: npm i`,
        `${item}codeBlock: if x:\n    run()`,
        `${item}paragraph: b`
      ]
    ]
  ])('keeps %s beside the bullet', (_name, markdown, expected) => {
    expect(outline(markdown)).toEqual(expected)
    expect(outline(roundTrip(markdown))).toEqual(expected)
  })

  it.each([
    ['a task', '1. a\n   - [ ] b\n         ```\n         x\n    - [ ] c'],
    ['a nested item', '1. a\n   - [ ] b\n     - sub\n           ```\n    - [ ] c']
  ])('keeps the next task after an over-indented fence line below %s', (_name, markdown) => {
    expect(outline(markdown)).toContain(`${task}paragraph: c`)
    const once = roundTrip(markdown)
    expect(outline(once)).toContain(`${task}paragraph: c`)
    expect(roundTrip(once)).toBe(once)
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

describe('typed ordered list markers', () => {
  function type(editor: Editor, text: string): void {
    for (const char of text) {
      const { from, to } = editor.state.selection
      const insert = () => editor.state.tr.insertText(char, from, to)
      const handled = editor.view.someProp('handleTextInput', (handle) =>
        handle(editor.view, from, to, char, insert)
      )
      if (!handled) {
        editor.view.dispatch(insert())
      }
    }
  }

  const typed = (text: string): { markdown: string; blockType: string | undefined } => {
    const codec = createRichMarkdownEditorCodec()
    const element = document.createElement('div')
    document.body.append(element)
    const editor = new Editor({
      element,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor('', codec),
      contentType: 'markdown'
    })
    try {
      type(editor, text)
      return {
        markdown: editor.getMarkdown().trimEnd(),
        blockType: editor.getJSON().content?.[0]?.type
      }
    } finally {
      editor.destroy()
      element.remove()
    }
  }

  it('keeps numbered links and a following full stop as a paragraph', () => {
    expect(typed('[1](docs/a.md). first')).toEqual({
      markdown: '[1](docs/a.md). first',
      blockType: 'paragraph'
    })
    expect(typed('[1](docs/a.md)[2](docs/b.md). next')).toEqual({
      markdown: '[1](docs/a.md)[2](docs/b.md). next',
      blockType: 'paragraph'
    })
  })

  it('still turns a typed number into an ordered list', () => {
    expect(typed('1. item')).toEqual({ markdown: '1. item', blockType: 'orderedList' })
  })
})
