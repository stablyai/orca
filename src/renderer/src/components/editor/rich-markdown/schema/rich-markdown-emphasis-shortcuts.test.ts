// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { expect, it } from 'vitest'
import { createGitHubComposerSourceSync } from '@/components/github/github-markdown-composer-source-sync'
import { mergeRichMarkdownSource } from '../document/rich-markdown-block-source'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function savedAfter(edit: (view: Editor['view']) => void, content = ''): string {
  const element = document.createElement('div')
  const extensions = createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() })
  const editor = new Editor({ element, extensions, content, contentType: 'markdown' })
  try {
    edit(editor.view)
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

function typeText(view: Editor['view'], text: string): void {
  for (const char of text) {
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(char, from, to)
    const handled = view.someProp('handleTextInput', (handle) =>
      handle(view, from, to, char, insert)
    )
    if (!handled) {
      view.dispatch(insert())
    }
  }
}

function savedAfterTyping(text: string): string {
  return savedAfter((view) => typeText(view, text))
}

function savedAfterPasting(text: string): string {
  return savedAfter((view) => view.pasteText(text))
}

it('saves `**` and `~~` typed after CJK text as typed, without escaping or dropping any', () => {
  for (const line of [
    '请**不要**删除：**旧接口**。',
    'これは~~古い~~です',
    '이것은**중요**합니다',
    '用`变量**2**`表示，参数**kwargs`a**b`',
    '**`npm`**安装依赖'
  ]) {
    expect(savedAfterTyping(line)).toBe(line)
    expect(savedAfterPasting(line)).toBe(line)
  }
  expect(savedAfterTyping('见 https://a.com/中**x** 吧')).toContain('](https://a.com/中**x**)')
})

it('keeps emphasis on inline code that is read back from the page or cut in two', () => {
  const line = '**`a`** and **b `c d`** e'
  const readBack = savedAfter((view) => {
    const topNode = view.state.doc.child(0)
    const dom = view.dom.querySelector('p')!
    const { content } = view
      .someProp('domParser')!
      .parse(dom, { topNode, preserveWhitespace: true })
    view.dispatch(view.state.tr.replaceWith(1, 1 + topNode.content.size, content))
  }, line)
  expect(readBack).toBe(line)
  const boldTail = savedAfter((view) => {
    const { tr, schema } = view.state
    view.dispatch(tr.addMark(3, 4, schema.marks.bold.create()))
  }, '`a b`')
  expect(boldTail).toBe('``a ``**`b`**')
  const besideStars = savedAfter((view) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
    typeText(view, 'q')
  }, '**`c`**** z')
  expect(besideStars).toBe('**`c`**** zq')

  const dense = Array.from({ length: 125 }, () => 'word ***`a`*** *and **`b`** too*').join(' ')
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec })
  })
  const sync = createGitHubComposerSourceSync('', codec)
  sync.showSource(editor, `Intro\n\n${dense}`)
  editor.view.dispatch(editor.state.tr.insertText('!', 6))
  expect(sync.readEdit(editor)).toBe(`Intro!\n\n${dense}`)
  expect(mergeRichMarkdownSource(editor, `Intro\n\n${dense}`)).toBe(`Intro!\n\n${dense}`)
  editor.view.dispatch(editor.state.tr.insertText('x', 9))
  expect(sync.readEdit(editor)).toBe(`Intro!\n\nx${dense}`)
  editor.commands.undo()
  expect(sync.readEdit(editor)).toBe(`Intro!\n\n${dense}`)
  editor.destroy()
})

it('never saves emphasis around code that would reopen as visible asterisks', () => {
  const crossing = savedAfter((view) => {
    const { tr, schema } = view.state
    view.dispatch(tr.addMark(5, 21, schema.marks.italic.create()))
  }, '**Run `npm i` first** then wait')
  expect(crossing).toBe('**Run *`npm i` first*** *then* wait')
  const pasted = savedAfter((view) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    view.pasteHTML('<strong><code>npm</code></strong>')
  }, '使用安装')
  expect(pasted).toBe('使用`npm`安装')
  const rest = ` ${'word '.repeat(20)}**\`a\`**`.repeat(300)
  const long = savedAfter((view) => {
    view.dispatch(view.state.tr.insert(2, view.state.schema.text('s')))
  }, `**\`a\`**${rest}`)
  expect(long).toBe(`\`a\`s${rest}`)
  for (const line of ['call `__init__` first', '`a *b` c* d']) {
    expect(savedAfterPasting(line)).toBe(line)
  }
})

it('keeps every delimiter typed or pasted between the backticks of inline code', () => {
  for (const code of [
    'from __future__ import annotations',
    'SELECT *, count(*) FROM t',
    'a ~~b~~',
    'if [[ -f .env ]]; then'
  ]) {
    const line = `Use \`${code}\` and **this**`
    expect(savedAfterTyping(line)).toBe(line)
    const pasted = savedAfter((view) => {
      typeText(view, 'Use `')
      view.pasteText(code)
      typeText(view, '` and **this**')
    })
    expect(pasted).toBe(line)
  }
  for (const line of [
    'don`t do *this*',
    'п`ять *слів*',
    '**Ctrl+`** opens *this*',
    '*args and `**kwargs`'
  ]) {
    expect(savedAfterTyping(line)).toBe(line)
  }
})

it('never marks the words between two pairs when an earlier pair stays text', () => {
  for (const line of [
    '使用React**组件**进行**处理**数据',
    '共3**个**文件**夹**',
    '请**注意：**这里**重要**',
    '请**不要（重要）**删除**旧接口**',
    '请~~注意：~~这里~~重要~~',
    '原价~~100~200元~~现价~~50元~~起',
    '姓名李**，请**核对**后**提交**',
    '2 ** 3 等于**八**而**不是**六'
  ]) {
    const literal = line.replace(/[*~]/g, '\\$&')
    expect(savedAfterTyping(line)).toBe(literal)
    expect(savedAfterPasting(line)).toBe(literal)
  }
  const starsInCode = '用`a**b`时，请**注意**和**重启**'
  expect(savedAfterTyping(starsInCode)).toBe(starsInCode)
  expect(savedAfterPasting(starsInCode)).toBe(starsInCode)
  const starsEndCode = '用`变量**`和**重要**的'
  expect(savedAfterTyping(starsEndCode)).toBe(starsEndCode)
  expect(savedAfterPasting(starsEndCode)).toBe('用`变量**`和\\*\\*重要\\*\\*的')
})

it('keeps typed links and the surrounding text when other input rules run', () => {
  for (const line of [
    'See [the docs](https://example.com/guide) for the flag.',
    'See [local](./docs/guide.md) here.',
    '- [*.md](docs/) and `a*b` c',
    'see [*](u)a* b',
    '[1](url). Next',
    '[`run`](docs/run.md) first',
    '[a](one)[b](two) after',
    '[outer](https://example.com/[id](v))',
    '[~~foo](u) and `b~~c` tail'
  ]) {
    expect(savedAfterTyping(line)).toBe(line)
  }
  // The emphasis pair opens before '[', so the text stays literal and the label keeps its `*`.
  expect(savedAfterTyping('*[*.md](docs/)* z')).toBe('*\\[*.md\\](docs/)* z')
  expect(savedAfterTyping('See [the _id](docs/user_id.md) here.')).toBe(
    'See [the \\_id](docs/user_id.md) here.'
  )
  expect(savedAfterTyping('`see [a](u)` C:\\`see [b](u)` and [docs](u) z')).toBe(
    '`see [a](u)` C:\\\\`see [b](u)` and [docs](u) z'
  )
  expect(savedAfterTyping('[!](a)[b](v) x')).toBe('[!](a)\\[b\\](v) x')
  expect(savedAfterTyping('See [docs](u) and [$x$](v) after')).toBe(
    'See [docs](u) and \\[$x$\\](v) after'
  )
  expect(savedAfterTyping('- [_id](docs/id.md): `user_id` field')).toBe(
    '- [\\_id](docs/id.md): `user_id` field'
  )
  expect(savedAfterTyping('- [_id](docs/id.md): see https://e.com/user_id now')).toBe(
    '- [\\_id](docs/id.md): see [https://e.com/user_id](https://e.com/user_id) now'
  )
  expect(
    savedAfterTyping('- [_app.tsx](src/_app.tsx) and [_document.tsx](src/_document.tsx) here')
  ).toBe('- [\\_app.tsx](src/_app.tsx) and [\\_document.tsx](src/_document.tsx) here')
})

it('keeps text pasted right after a typed link out of the link', () => {
  const markdown = savedAfter((view) => {
    typeText(view, '[`_app`](src/_app.tsx)')
    view.pasteText(' and [_b')
    typeText(view, '_ c')
  })
  expect(markdown).toBe('[`_app`](src/_app.tsx) and [\\_b\\_ c')
})

it('keeps brackets typed inside math in the formula', () => {
  expect(savedAfterTyping('The $$\\mathcal{F}[f_n](x)$$ and [docs](u) z')).toBe(
    'The $\\mathcal{F}[f_n](x)$ and [docs](u) z'
  )
  expect(savedAfterTyping('$$\\text{see https://e.com now}$$ z')).toBe(
    '$\\text{see https://e.com now}$ z'
  )
  expect(savedAfterTyping('$$$x https://e.com y$$$')).toBe('$$\nx https://e.com y\n$$')
})

it('keeps the address of a typed link whose label only looks like a URL', () => {
  const line = '![Fig [TODO: x](https://e.com/a)](img.png) z'
  expect(savedAfterTyping(line)).toContain('[TODO: x](https://e.com/a)')
})

it('does not fold a link into the alt text of a later image', () => {
  const line = '![alt](my file.png) see [docs](https://e.com/x) ![b](b.png) z'
  const markdown = savedAfter((view) => {
    typeText(view, line)
    // A single image with the link in its alt text can serialize to the same string.
    expect(view.state.doc.firstChild?.textContent).toBe('![alt](my file.png) see docs  z')
  })
  expect(markdown).toBe(line)
})

it('does not fold a link into the address of an earlier pasted image', () => {
  const markdown = savedAfter((view) => {
    view.pasteText('![shot](a.png)')
    typeText(view, '[docs](https://e.com/g)![npm](n.svg) z')
  })
  expect(markdown).toContain('[docs](https://e.com/g)')
})

it('keeps a declined link in unfinished image syntax as text', () => {
  const line = '![unfinished [docs](https://a<b)'
  const markdown = savedAfter((view) => {
    typeText(view, line)
    expect(view.state.doc.firstChild?.toJSON().content).toEqual([{ type: 'text', text: line }])
  })
  savedAfter((view) => {
    expect(view.state.doc.firstChild?.textContent).toBe(line)
  }, markdown)
})

it('makes an image from a typed `![alt](` and a pasted address', () => {
  const markdown = savedAfter((view) => {
    typeText(view, '![alt](')
    view.pasteText('https://e.com/x.png')
    typeText(view, ')')
  })
  expect(markdown).toBe('![alt](https://e.com/x.png)')
})

it('keeps brackets in inline code when a typed image is reopened', () => {
  const line = 'Before ![`[`](x) after'
  const checkImage = (view: Editor['view']) => {
    expect(view.state.doc.firstChild?.toJSON().content).toMatchObject([
      { text: 'Before ' },
      { type: 'image', attrs: { alt: '`[`', src: 'x' } },
      { text: ' after' }
    ])
  }
  const markdown = savedAfter((view) => {
    typeText(view, line)
    checkImage(view)
  })
  expect(markdown).toBe(line)
  savedAfter(checkImage, markdown)
})

it('keeps syntax typed inside a link literal when its label is parsed again', () => {
  const markdown = savedAfter((view) => {
    typeText(view, '[label](original)')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    typeText(view, '[a](u)')
  })
  expect(markdown).toBe('[la\\[a&#93;(u)bel](original)')
  savedAfter((view) => {
    expect(view.state.doc.firstChild?.toJSON().content).toMatchObject([
      { text: 'la[a](u)bel', marks: [{ type: 'link', attrs: { href: 'original' } }] }
    ])
  }, markdown)
})

it('keeps `](` typed inside a linked toggle title when it is reopened', () => {
  const toggle = '<details open>\n<summary>[label](original)</summary>\n\nbody\n\n</details>'
  const markdown = savedAfter((view) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)))
    typeText(view, 'x](y')
  }, toggle)
  expect(markdown).toBe(toggle.replace('label', 'lax\\](ybel'))
  expect(savedAfter(() => {}, markdown)).toBe(markdown)
})

it('still turns a line that starts with a link into a heading, list or quote', () => {
  for (const marker of ['# ', '- ', '1. ', '> ']) {
    const markdown = savedAfter((view) => {
      typeText(view, '[docs](u) tail')
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
      typeText(view, marker)
    })
    expect(markdown).toBe(`${marker}[docs](u) tail`)
  }
})

function savedAfterWrapping(content: string, marker: string): string {
  return savedAfter((view) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)))
    typeText(view, marker)
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
    typeText(view, marker)
  }, content)
}

it('wraps an existing line that starts or ends with a link', () => {
  for (const line of ['[docs](u) tail', 'see [docs](u)', '[a](u) and [b](v)']) {
    expect(savedAfterWrapping(line, '**')).toBe(`**${line}**`)
  }
})

it('keeps a retyped first letter of a line-start link in its label', () => {
  const markdown = savedAfter((view) => {
    const { doc, tr } = view.state
    const marks = doc.resolve(1).marksAcross(doc.resolve(2))
    view.dispatch(tr.delete(1, 2).ensureMarks(marks ?? []))
    typeText(view, 'D')
  }, '[docs](u)')
  expect(markdown).toBe('[Docs](u)')
})
