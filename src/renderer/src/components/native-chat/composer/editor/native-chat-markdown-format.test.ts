import { describe, expect, it } from 'vitest'
import {
  headingLevelAt,
  markdownFormatEdit,
  markdownTableInsert,
  type MarkdownFormatCommand,
  type MarkdownFormatEdit
} from './native-chat-markdown-format'

function applyEdit(text: string, edit: MarkdownFormatEdit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

describe('markdown formatting round trips', () => {
  it('unwraps bold on the second toggle of the same selection', () => {
    const first = markdownFormatEdit('say hi', 4, 6, 'bold')
    const wrapped = applyEdit('say hi', first)
    expect(wrapped).toBe('say **hi**')
    const second = markdownFormatEdit(wrapped, first.selectionStart, first.selectionEnd, 'bold')
    expect(applyEdit(wrapped, second)).toBe('say hi')
  })

  it('does not read a single star inside a bold run as italic', () => {
    const edit = markdownFormatEdit('**hi**', 2, 4, 'italic')
    expect(applyEdit('**hi**', edit)).toBe('***hi***')
  })

  it('removes a style the selection already has, in any marker and across runs', () => {
    const run = (text: string) => applyEdit(text, markdownFormatEdit(text, 0, text.length, 'bold'))
    expect(run('__hello__')).toBe('hello')
    expect(run('**a** **b**')).toBe('a b')
  })

  it('leaves a style or heading whose removal would hide characters', () => {
    const bold = '**- item**'
    expect(applyEdit(bold, markdownFormatEdit(bold, 0, bold.length, 'bold'))).toBe(bold)
    expect(applyEdit('# ---', markdownFormatEdit('# ---', 0, 5, 'paragraph'))).toBe('# ---')
  })

  it('reads hashes after a task box as text, not a heading', () => {
    const task = '- [ ] # heading'
    expect(headingLevelAt(task, 0, task.length)).toBe(0)
    expect(applyEdit(task, markdownFormatEdit(task, 0, task.length, 'paragraph'))).toBe(task)
  })

  it('starts a list at 1 under a number that is paragraph text', () => {
    const text = 'intro\n2. release\nnext'
    expect(applyEdit(text, markdownFormatEdit(text, 17, text.length, 'numberedList'))).toBe(
      'intro\n2. release\n1. next'
    )
  })

  it('moves the code in a list item with the item when its marker widens', () => {
    const text = '- item\n  ```\n  code\n  ```'
    expect(applyEdit(text, markdownFormatEdit(text, 0, text.length, 'numberedList'))).toBe(
      '1. item\n   ```\n   code\n   ```'
    )
  })

  it('keeps a number the parser reads as text when making a list', () => {
    const text = 'intro\n2. release'
    expect(applyEdit(text, markdownFormatEdit(text, 6, text.length, 'numberedList'))).toBe(
      'intro\n1. 2. release'
    )
    expect(applyEdit(text, markdownFormatEdit(text, 6, text.length, 'bulletList'))).toBe(
      'intro\n- 2. release'
    )
  })

  it('removes a numbered list when the same lines are toggled again', () => {
    const first = markdownFormatEdit('a\nb', 0, 3, 'numberedList')
    const numbered = applyEdit('a\nb', first)
    expect(numbered).toBe('1. a\n2. b')
    const second = markdownFormatEdit(
      numbered,
      first.selectionStart,
      first.selectionEnd,
      'numberedList'
    )
    expect(applyEdit(numbered, second)).toBe('a\nb')
  })

  it('sets a heading and removes it when the same level is applied again', () => {
    const first = markdownFormatEdit('hello', 0, 5, 'heading1')
    const headed = applyEdit('hello', first)
    expect(headed).toBe('# hello')
    const second = markdownFormatEdit(headed, first.selectionStart, first.selectionEnd, 'heading1')
    expect(applyEdit(headed, second)).toBe('hello')
  })

  it('switches a heading level to a paragraph', () => {
    const edit = markdownFormatEdit('## hello', 3, 8, 'paragraph')
    expect(applyEdit('## hello', edit)).toBe('hello')
  })

  it('numbers each nesting level from 1, and a level that returns carries on', () => {
    const text = 'a\n  b\n    c\n  d\ne\n  f'
    const edit = markdownFormatEdit(text, 0, text.length, 'numberedList')
    expect(applyEdit(text, edit)).toBe('1. a\n   1. b\n      1. c\n   2. d\n2. e\n   1. f')
  })

  it('keeps nested items nested when the marker gets wider or narrower', () => {
    const list = '- a\n  - b\n- c'
    const run = (text: string, end: number, command: 'numberedList' | 'bulletList') =>
      applyEdit(text, markdownFormatEdit(text, 0, end, command))
    expect(run(list, list.length, 'numberedList')).toBe('1. a\n   1. b\n2. c')
    expect(run('1. a\n   1. b', 12, 'bulletList')).toBe('- a\n  - b')
    expect(run(list, 3, 'numberedList')).toBe('1. a\n   - b\n- c')
  })

  it('keeps the characters a command must not read as its own', () => {
    const run = (text: string, command: 'clearFormatting' | 'italic' | 'inlineCode' | 'bold') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('`a*b*c` and **d** 2 * 3 * 4', 'clearFormatting')).toBe('a\\*b\\*c and d 2 * 3 * 4')
    expect(run('**hi**', 'italic')).toBe('***hi***')
    expect(run('a`b', 'inlineCode')).toBe('``a`b``')
    expect(run('foo\n\n- bar', 'bold')).toBe('**foo**\n\n- **bar**')
  })

  it('leaves an empty list item in a selection as it is', () => {
    const run = (text: string, command: 'heading1' | 'inlineCode' | 'bold') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('- a\n-\n- c', 'heading1')).toBe('- # a\n-\n- # c')
    expect(run('- a\n-\n- c', 'bold')).toBe('- **a**\n-\n- **c**')
    expect(run('1. a\n2.\n3. c', 'inlineCode')).toBe('1. `a`\n2.\n3. `c`')
    // Alone, the empty item gets the heading after its marker.
    // An empty pair after a lone `*` would make a rule of both.
    expect(applyEdit('text\n*', markdownFormatEdit('text\n*', 6, 6, 'bold'))).toBe('text\n*')
    // Nor may it make or undo an underlined heading, or trade one rule for another.
    const pair = (text: string, at: number, command: 'italic' | 'bold') =>
      applyEdit(text, markdownFormatEdit(text, at, at, command))
    expect(pair('\n-', 0, 'italic')).toBe('\n-')
    expect(pair('> \na\n- ', 1, 'italic')).toBe('> \na\n- ')
    expect(pair('- **\n__\n---', 2, 'bold')).toBe('- **\n__\n---')
    const alone = markdownFormatEdit('- a\n\n-', 6, 6, 'heading1')
    expect(applyEdit('- a\n\n-', alone)).toBe('- a\n\n- # ')
    expect(alone.selectionStart).toBe(9)
  })

  it('leaves the blocks and cells around a table alone', () => {
    const headed = '| a | b |\n| --- | --- |\n# keep | this'
    expect(applyEdit(headed, markdownFormatEdit(headed, 2, 2, 'tableDelete'))).toBe('# keep | this')
    const short = '| a | b |\n| --- | --- |\n| x |'
    expect(applyEdit(short, markdownFormatEdit(short, 6, 6, 'tableDeleteColumn'))).toBe(
      '| a |\n| --- |\n| x |'
    )
    // A no-break space is cell text, which Markdown does not trim.
    const spaced = '| a | b |\n| --- | --- |\n|  x  | y |'
    expect(applyEdit(spaced, markdownFormatEdit(spaced, 6, 6, 'tableDeleteColumn'))).toBe(
      '| a |\n| --- |\n|  x  |'
    )
    expect(applyEdit('tail', markdownTableInsert('tail', 0, 0, 1, 1))).toBe(
      '| Column 1 |\n| --- |\n\ntail'
    )
  })

  it('takes a table to be what the markdown parser takes it to be', () => {
    const run = (text: string, command: 'tableDelete' | 'tableInsertColumnRight') =>
      applyEdit(text, markdownFormatEdit(text, text.indexOf('a'), text.indexOf('a'), command))
    expect(run('| a |\n| --- |\n<div>keep | this</div>', 'tableDelete')).toBe(
      '<div>keep | this</div>'
    )
    expect(run('| a |\n| --- |\nrow', 'tableDelete')).toBe('')
    expect(run('| a | b |\n| --- |\n| x |', 'tableDelete')).toBe('| a | b |\n| --- |\n| x |')
    expect(run('- item\n\n  | a |\n  | --- |\n  | x |', 'tableInsertColumnRight')).toBe(
      '- item\n\n  | a |  |\n  | --- | --- |\n  | x |  |'
    )
  })

  it('clears only what the parser reads as formatting', () => {
    const clear = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, 'clearFormatting'))
    const fenced = '```\nconst s = "**secret**";\n```'
    expect(clear(fenced)).toBe(fenced)
    expect(clear('\\*literal\\* and **bold**')).toBe('\\*literal\\* and bold')
    expect(clear('[x](https://example.com/a(b)c) ***both***')).toBe('x both')
  })

  it('styles and fences a selection so that it still parses', () => {
    const run = (text: string, command: 'bold' | 'codeBlock') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('hello ', 'bold')).toBe('**hello** ')
    expect(run('a\n```\nb', 'codeBlock')).toBe('````\na\n```\nb\n````')
  })

  it('keeps escaped stars, a following list item and code that looks like markdown', () => {
    const italic = markdownFormatEdit('\\*hi*', 2, 4, 'italic')
    expect(applyEdit('\\*hi*', italic)).toBe('\\**hi**')
    const list = '- | a |\n  | --- |\n- keep'
    expect(applyEdit(list, markdownFormatEdit(list, 4, 4, 'tableDelete'))).toBe('- \n- keep')
    const clear = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, 'clearFormatting'))
    expect(clear('`---`')).toBe('\\-\\-\\-')
    expect(clear('`&copy;`')).toBe('\\&copy\\;')
    expect(clear('see `https://example.com`')).toBe('see https://example.com')
  })

  it('reads escapes, tabs and brackets the way markdown does', () => {
    const run = (
      text: string,
      command: 'italic' | 'clearFormatting' | 'numberedList' | 'link',
      from = 0,
      to = text.length
    ) => applyEdit(text, markdownFormatEdit(text, from, to, command))
    expect(run('*hi\\*', 'italic', 1, 4)).toBe('**hi\\**')
    // Shows as `a\|b`: the backslash and the pipe are each escaped.
    expect(run('`a\\|b`', 'clearFormatting')).toBe('a\\\\\\|b')
    expect(run('**# heading** and __1. one__', 'clearFormatting')).toBe('\\# heading and 1. one')
    expect(run('> **1. one**', 'clearFormatting')).toBe('> 1\\. one')
    expect(run('- a\n\t- b\n    - c', 'numberedList')).toBe('1. a\n     1. b\n     2. c')
    expect(run('a]b [c]', 'link')).toBe('[a\\]b [c]](https://)')
  })

  it('makes a selected address the link target and selects a label to type', () => {
    const url = 'https://github.com/stablyai/orca/pull/57368'
    const text = `see ${url} now`
    const made = markdownFormatEdit(text, 4, 4 + url.length, 'link')
    const next = applyEdit(text, made)
    expect(next).toBe(`see [text](${url}) now`)
    expect(next.slice(made.selectionStart, made.selectionEnd)).toBe('text')
    // Balanced parentheses stay in the address; a list marker stays outside the link.
    const wiki = 'https://en.wikipedia.org/wiki/A_(b)'
    expect(
      applyEdit(`- ${wiki}`, markdownFormatEdit(`- ${wiki}`, 0, wiki.length + 2, 'link'))
    ).toBe(`- [text](${wiki})`)
    expect(applyEdit('mailto:a@b.dev', markdownFormatEdit('mailto:a@b.dev', 0, 14, 'link'))).toBe(
      '[text](mailto:a@b.dev)'
    )
    // A lone parenthesis would end a bare target, so the address goes in angle brackets; `&` and
    // `\` are escaped so the target reads back as the address selected.
    const open = 'https://x.dev/a('
    expect(applyEdit(open, markdownFormatEdit(open, 0, open.length, 'link'))).toBe(
      `[text](<${open}>)`
    )
    const entity = 'https://x.dev/?a=1&amp;b=2\\_c'
    expect(applyEdit(entity, markdownFormatEdit(entity, 0, entity.length, 'link'))).toBe(
      '[text](https://x.dev/?a=1&amp;amp;b=2\\\\_c)'
    )
    // Words that are not an address alone still become the label.
    expect(
      applyEdit('go https://x.dev', markdownFormatEdit('go https://x.dev', 0, 16, 'link'))
    ).toBe('[go https://x.dev](https://)')
  })

  it('does not drop characters that are code or that end a link label', () => {
    const code = '`**alpha**`'
    expect(applyEdit(code, markdownFormatEdit(code, 3, 8, 'bold'))).toBe(code)
    const spanned = '`**alpha**\n**beta**`'
    expect(applyEdit(spanned, markdownFormatEdit(spanned, 1, 19, 'bold'))).toBe(spanned)
    const open = '~~~\n**alpha**'
    expect(applyEdit(open, markdownFormatEdit(open, 4, open.length, 'bold'))).toBe(open)
    const mixed = 'hello\n~~~\n**alpha**\n~~~'
    expect(applyEdit(mixed, markdownFormatEdit(mixed, 0, mixed.length, 'bold'))).toBe(
      '**hello**\n~~~\n**alpha**\n~~~'
    )
    expect(applyEdit('hello\\', markdownFormatEdit('hello\\', 0, 6, 'link'))).toBe(
      '[hello\\\\](https://)'
    )
  })

  it('styles the prose beside a code span and leaves the code as it is', () => {
    const bold = (text: string, from: number, to: number) =>
      applyEdit(text, markdownFormatEdit(text, from, to, 'bold'))
    expect(bold('`alpha` and `beta`', 1, 17)).toBe('`alpha` **and** `beta`')
    expect(bold('`alpha\nbeta` after\nlast', 13, 23)).toBe('`alpha\nbeta` **after**\n**last**')
  })

  it('carries a list on from the numbered item above at the same level', () => {
    const below = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, text.length, text.length, 'numberedList'))
    expect(below('5. a\nb')).toBe('5. a\n6. b')
    expect(below('5. a\n   1. x\n\nb')).toBe('5. a\n   1. x\n\n6. b')
    expect(below('5. a\n   b')).toBe('5. a\n   1. b')
    expect(below('5. a\ntext\nb')).toBe('5. a\ntext\n1. b')
  })

  it('reads a marker alone on its line as an empty item for list and quote commands', () => {
    const run = (text: string, command: 'bulletList' | 'numberedList' | 'quote') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('- a\n-\n- b', 'bulletList')).toBe('a\n\nb')
    expect(run('1. a\n2.\n3. b', 'numberedList')).toBe('a\n\nb')
    expect(run('1. a\n2.\n3. b', 'bulletList')).toBe('- a\n- \n- b')
    expect(run('-', 'bulletList')).toBe('')
    expect(run('-\n-\na', 'quote')).toBe('> \n> \n> a')
  })

  it('keeps a task that only the text below makes one', () => {
    const at = (text: string, caret: number, command: 'bulletList' | 'taskList') =>
      applyEdit(text, markdownFormatEdit(text, caret, caret, command))
    expect(at('- [ ]\nnext', 5, 'bulletList')).toBe('- [ ]\nnext')
    expect(at('- [x]\na b', 7, 'taskList')).toBe('- [x]\na b')
    expect(at('- [x]\n  x', 7, 'taskList')).toBe('- [x]\n  x')
    expect(at('- [ ]  \nfoo', 0, 'bulletList')).toBe('- [ ]  \nfoo')
  })

  it('adds a task beside an empty task already in the draft', () => {
    const task = (text: string, caret: number) =>
      applyEdit(text, markdownFormatEdit(text, caret, caret, 'taskList'))
    expect(task('buy milk\n\n- [ ] eggs\n- [ ] ', 3)).toBe('- [ ] buy milk\n\n- [ ] eggs\n- [ ] ')
    expect(task('a\n\n- [ ] ', 0)).toBe('- [ ] a\n\n- [ ] ')
    expect(task('x\n- [ ]', 0)).toBe('- [ ] x\n- [ ]')
  })

  it('reads the row Shift+Enter leaves under a task as a task to be typed', () => {
    const run = (text: string, start: number, end: number, command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, start, end, command))
    const row = '- [ ] a\n- [ ] '
    expect(run(row, row.length, row.length, 'bold')).toBe('- [ ] a\n- [ ] ****')
    expect(run(row, row.length, row.length, 'italic')).toBe('- [ ] a\n- [ ] **')
    expect(run(row, row.length, row.length, 'inlineCode')).toBe('- [ ] a\n- [ ] ``')
    expect(run('- [ ] ', 6, 6, 'bulletList')).toBe('- ')
    expect(run('- [ ] ', 6, 6, 'numberedList')).toBe('1. ')
    expect(run('- [ ] ', 6, 6, 'quote')).toBe('> ')
    expect(run('- [ ] ', 6, 6, 'taskList')).toBe('')
    expect(run(row, 0, row.length, 'taskList')).toBe('a\n')
  })

  it('clears a style whose text alone is selected, as a double-click selects it', () => {
    const run = (text: string, start: number, end: number) =>
      applyEdit(text, markdownFormatEdit(text, start, end, 'clearFormatting'))
    expect(run('**a**', 2, 3)).toBe('a')
    expect(run('x ***ab*** y', 5, 7)).toBe('x ab y')
    expect(run('`a`', 1, 2)).toBe('a')
    expect(run('**ab**', 2, 3)).toBe('**ab**')
  })

  it('takes markers off a selection with blank lines between its items', () => {
    const run = (text: string, command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('- a\n\n- b', 'bulletList')).toBe('a\n\nb')
    expect(run('1. a\n\n2. b', 'numberedList')).toBe('a\n\nb')
    expect(run('- [ ] a\n\n- [ ] b', 'taskList')).toBe('a\n\nb')
    expect(run('\n- a\n- b', 'bulletList')).toBe('\na\nb')
  })

  it('replaces only the quote of a quoted item of the kind asked for', () => {
    const run = (text: string, command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, text.length, text.length, command))
    expect(run('> - [ ] a', 'taskList')).toBe('- [ ] a')
    expect(run('> - a', 'bulletList')).toBe('- a')
    expect(run('> - a', 'taskList')).toBe('- [ ] a')
    expect(run('> 1. a', 'taskList')).toBe('1. [ ] a')
    expect(run('> - ', 'taskList')).toBe('- [ ] ')
    expect(run('> -', 'taskList')).toBe('- [ ] ')
  })

  it('switches between bullets and a task list, and toggles each off', () => {
    const run = (text: string, command: 'bulletList' | 'taskList') =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    expect(run('a', 'taskList')).toBe('- [ ] a')
    expect(run('- a', 'taskList')).toBe('- [ ] a')
    expect(run('- [x] a', 'taskList')).toBe('a')
    expect(run('- [x] a', 'bulletList')).toBe('- a')
  })

  it('inserts a table of the chosen size with its first header cell selected', () => {
    const edit = markdownTableInsert('abc', 3, 3, 3, 3)
    const text = applyEdit('abc', edit)
    expect(text).toBe(
      'abc\n\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n'
    )
    expect(text.slice(edit.selectionStart, edit.selectionEnd)).toBe('Column 1')
    expect(applyEdit('', markdownTableInsert('', 0, 0, 1, 1))).toBe('| Column 1 |\n| --- |\n')
  })

  it('reports a heading level only when every selected line has it', () => {
    expect(headingLevelAt('## a\n## b', 0, 9)).toBe(2)
    expect(headingLevelAt('a', 0, 0)).toBe(0)
    expect(headingLevelAt('## a\nb', 0, 6)).toBeNull()
  })

  it('inserts a column after the caret cell in every row', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const edit = markdownFormatEdit(table, 6, 6, 'tableInsertColumnRight')
    expect(applyEdit(table, edit)).toBe('| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  |')
  })

  it('reads a task by the parser: a bare `[x]` is text, and a task keeps one checkbox', () => {
    const all = (text: string, command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, command))
    // A box with nothing after it is the row Shift+Enter leaves under a task.
    expect(all('- [x] ', 'bulletList')).toBe('- ')
    expect(all('1. [x] task', 'taskList')).toBe('task')
    expect(all('- a\n1. [x] b', 'taskList')).toBe('- [ ] a\n- [x] b')
    expect(all('- [x] done', 'numberedList')).toBe('1. done')
    // A task cannot hold a heading or a quote as such; their markers would show as text.
    expect(all('# Heading', 'taskList')).toBe('# Heading')
    expect(all('> > deep', 'taskList')).toBe('> > deep')
    expect(all('# Heading', 'bulletList')).toBe('- # Heading')
  })

  it('takes a list item text into the quote that replaces its marker', () => {
    const text = '10. item\n\n    continuation'
    expect(applyEdit(text, markdownFormatEdit(text, 0, text.length, 'quote'))).toBe(
      '> item\n> \n> continuation'
    )
    // The item's lines go with it when only its first line is selected.
    expect(applyEdit(text, markdownFormatEdit(text, 2, 2, 'quote'))).toBe(
      '> item\n> \n> continuation'
    )
  })

  it('keeps the tabs of code an item holds when its marker changes, goes or becomes a quote', () => {
    const text = '- recipe\n  ```make\n  target:\n  \tcc main.c\n  ```'
    const run = (command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, 2, 2, command))
    expect(run('numberedList')).toBe('1. recipe\n   ```make\n   target:\n   \tcc main.c\n   ```')
    expect(run('bulletList')).toBe('recipe\n```make\ntarget:\n\tcc main.c\n```')
    expect(run('quote')).toBe('> recipe\n> ```make\n> target:\n> \tcc main.c\n> ```')
  })

  it('takes a code span off with its own delimiter runs', () => {
    const text = '```a`b```'
    expect(applyEdit(text, markdownFormatEdit(text, 3, 6, 'inlineCode'))).toBe('a`b')
    expect(applyEdit('``code``', markdownFormatEdit('``code``', 2, 6, 'inlineCode'))).toBe('code')
    // Out of its span, `---` would be a rule, so the span stays.
    expect(applyEdit('`---`', markdownFormatEdit('`---`', 0, 5, 'inlineCode'))).toBe('`---`')
  })

  it('round-trips an escaped pipe through a code span outside a table', () => {
    const code = (text: string) =>
      applyEdit(text, markdownFormatEdit(text, 0, text.length, 'inlineCode'))
    expect(code('a\\|b')).toBe('`a|b`')
    expect(code('`a\\|b`')).toBe('a\\\\|b')
    expect(code('a\\\\|b')).toBe('`a\\|b`')
  })

  it('adds no empty pair where what is typed would not show as itself', () => {
    const at = (marked: string, command: MarkdownFormatCommand) => {
      const caret = marked.indexOf('^')
      const text = marked.replace('^', '')
      return applyEdit(text, markdownFormatEdit(text, caret, caret, command))
    }
    expect(at('[foo](http^s://example.com)', 'bold')).toBe('[foo](https://example.com)')
    expect(at('`al^pha`', 'inlineCode')).toBe('`alpha`')
    expect(at('# hi ###^', 'bold')).toBe('# hi ###')
    expect(at('abc\\^', 'link')).toBe('abc\\')
    // Before an indented code line's text, a link would turn the code into a paragraph.
    expect(at('^    x', 'link')).toBe('    x')
    expect(at('a ^b', 'link')).toBe('a [text](https://)b')
    // The link goes after the item's indent, so the paragraph stays in the item.
    expect(at('- a\n\n^  b', 'link')).toBe('- a\n\n  [text](https://)b')
    // Above `---`, a pair or link would make the rule a heading's underline.
    expect(at('^\n---', 'link')).toBe('\n---')
    expect(at('^\n---', 'italic')).toBe('\n---')
    expect(at('> ^\n> ---', 'inlineCode')).toBe('> \n> ---')
    expect(at('^', 'bold')).toBe('****')
    // An empty marker under a paragraph would underline it as a heading.
    expect(at('hello\n^', 'bulletList')).toBe('hello\n')
    expect(at('-^ a\n- ', 'bulletList')).toBe('- a\n- ')
    // An empty task's box is text, which would take a definition below in as more text.
    expect(at('^\n[a]: u', 'taskList')).toBe('\n[a]: u')
    expect(at('```js\nalpha^\nbeta\n```', 'codeBlock')).toBe('```js\nalpha\nbeta\n```')
    expect(at('ab^', 'bold')).toBe('ab****')
    expect(at('😀^', 'bold')).toBe('😀****')
    expect(at('```js\nlet x = 1;^\n```', 'horizontalRule')).toBe('```js\nlet x = 1;\n```')
  })

  it('links no blank selection, nor one that would end HTML across lines', () => {
    const run = (text: string, start: number, end: number) =>
      applyEdit(text, markdownFormatEdit(text, start, end, 'link'))
    expect(run('one\ntwo', 3, 4)).toBe('one\ntwo')
    expect(run('a   b', 1, 4)).toBe('a   b')
    expect(run('>  - n\n<!--', 6, 7)).toBe('>  - n\n<!--')
  })

  it('keeps a no-break space and a code span’s spaces as they are under a new marker', () => {
    const spaced = ' hello'
    expect(applyEdit(spaced, markdownFormatEdit(spaced, 0, 6, 'bulletList'))).toBe('-  hello')
    const span = '`a\n  b`'
    expect(applyEdit(span, markdownFormatEdit(span, 0, span.length, 'quote'))).toBe(span)
  })

  it('leaves lines whose heading or marker would change HTML or make code as they are', () => {
    const comment = 'Some text <!-- a note\nmore -->'
    for (const command of ['heading1', 'bulletList'] as const) {
      expect(applyEdit(comment, markdownFormatEdit(comment, 25, 25, command))).toBe(comment)
    }
    for (const heading of ['# <details>', '## <div>x</div>']) {
      expect(applyEdit(heading, markdownFormatEdit(heading, 3, 3, 'paragraph'))).toBe(heading)
    }
    const indented = 'Intro\n    indented continuation'
    expect(applyEdit(indented, markdownFormatEdit(indented, 5, 5, 'heading1'))).toBe(indented)
  })

  it('adds no empty pair that would open a fence and take the text in', () => {
    const lines = 'hello\nworld'
    expect(applyEdit(lines, markdownFormatEdit(lines, 0, 0, 'strike'))).toBe(lines)
    expect(applyEdit('> q', markdownFormatEdit('> q', 2, 2, 'strike'))).toBe('> q')
    expect(applyEdit('', markdownFormatEdit('', 0, 0, 'strike'))).toBe('')
    // An empty bold pair alone on a line is a rule only until its text is typed.
    expect(applyEdit('', markdownFormatEdit('', 0, 0, 'bold'))).toBe('****')
  })

  it('takes no marker off a line above a rule, which would make the rule its underline', () => {
    const cases = [
      ['- a\n---', 'bulletList'],
      ['1. a\n---', 'numberedList'],
      ['- [ ] a\n---', 'taskList'],
      ['> a\n---', 'quote'],
      ['# h\n---', 'paragraph'],
      ['# h\n---', 'heading1']
    ] as const
    for (const [text, command] of cases) {
      expect(applyEdit(text, markdownFormatEdit(text, 3, 3, command))).toBe(text)
    }
  })

  it('quotes an underlined heading whole or not at all', () => {
    const setext = 'Title\n---\nbody'
    expect(applyEdit(setext, markdownFormatEdit(setext, 2, 2, 'quote'))).toBe(setext)
    expect(applyEdit(setext, markdownFormatEdit(setext, 7, 7, 'quote'))).toBe(setext)
    expect(applyEdit(setext, markdownFormatEdit(setext, 0, 9, 'quote'))).toBe(
      '> Title\n> ---\nbody'
    )
  })

  it('keeps a heading in the nested item its line is indented to', () => {
    const at = (marked: string, command: MarkdownFormatCommand) => {
      const caret = marked.indexOf('^')
      const text = marked.replace('^', '')
      return applyEdit(text, markdownFormatEdit(text, caret, caret, command))
    }
    expect(at('- a\n  - b\n    c^', 'heading1')).toBe('- a\n  - b\n    # c')
    expect(at('10. a\n    c^', 'heading1')).toBe('10. a\n    # c')
    expect(at('- a\n  - b\n    # c^', 'heading1')).toBe('- a\n  - b\n    c')
    expect(headingLevelAt('10. x\n    # b', 12, 12)).toBe(1)
    // Without its hashes, the heading over an empty item would be underlined by its marker.
    expect(at('# a^\n- ', 'paragraph')).toBe('# a\n- ')
    expect(at('# a^\n-', 'heading1')).toBe('# a\n-')
    // A heading on a lazy line would end the item that line goes on with.
    expect(at('- a\nb^', 'heading1')).toBe('- a\nb')
    expect(at('a\nb^', 'heading1')).toBe('a\n# b')
  })

  it('links nothing across a blank line, and deletes no table that leaves an underline', () => {
    const run = (text: string, start: number, end: number, command: MarkdownFormatCommand) =>
      applyEdit(text, markdownFormatEdit(text, start, end, command))
    expect(run('a\n\nb', 0, 2, 'link')).toBe('a\n\nb')
    const listed = 'Intro\n- | a | b |\n  |---|---|'
    expect(run(listed, 10, 10, 'tableDelete')).toBe(listed)
  })

  it('takes code out of its span with its backslashes showing, and keeps table cells whole', () => {
    const text = 'use `\\d+\\.d+` here'
    expect(applyEdit(text, markdownFormatEdit(text, 5, 12, 'inlineCode'))).toBe(
      'use \\d+\\\\.d+ here'
    )
    // Coded again, the text shows as it did, escapes and all.
    const plain = 'use \\d+\\\\.d+ here'
    expect(applyEdit(plain, markdownFormatEdit(plain, 4, 13, 'inlineCode'))).toBe(text)
    // Out of its span, `<div>` would be HTML, so it stays code.
    const tag = '`<div>`'
    expect(applyEdit(tag, markdownFormatEdit(tag, 1, 6, 'inlineCode'))).toBe(tag)
    const table = '| a | b |\n|---|---|\n| \\| | x |'
    const cut = table.indexOf('\\|') + 1
    expect(applyEdit(table, markdownFormatEdit(table, cut - 1, cut, 'inlineCode'))).toBe(table)
  })

  it('quotes or lists a table whole or not at all', () => {
    const table = '| a | b |\n|---|---|\n  b'
    // Quoted without it, the pipeless row under the table would fall out of it.
    expect(applyEdit(table, markdownFormatEdit(table, 0, 19, 'quote'))).toBe(table)
    expect(applyEdit(table, markdownFormatEdit(table, 0, table.length, 'quote'))).toBe(
      '> | a | b |\n> |---|---|\n  > b'
    )
  })

  it('keeps a bare caret in a heading’s text when its hashes change', () => {
    const heading = '# hello ###'
    expect(markdownFormatEdit(heading, 7, 7, 'heading2').selectionStart).toBe(8)
    expect(markdownFormatEdit(heading, 7, 7, 'paragraph').selectionStart).toBe(5)
  })

  it('puts the caret on the line after an inserted rule', () => {
    const edit = markdownFormatEdit('hello', 5, 5, 'horizontalRule')
    const next = applyEdit('hello', edit)
    expect(`${next.slice(0, edit.selectionStart)}world${next.slice(edit.selectionStart)}`).toBe(
      'hello\n\n---\nworld'
    )
  })

  it('keeps a bare caret bare, on its line, after a block command', () => {
    for (const command of ['bulletList', 'numberedList', 'quote', 'heading1'] as const) {
      const edit = markdownFormatEdit('hello', 5, 5, command)
      const next = applyEdit('hello', edit)
      expect([edit.selectionStart, edit.selectionEnd]).toEqual([next.length, next.length])
    }
  })

  it('starts a task in an empty message, and leaves blank lines between selected lines blank', () => {
    const empty = markdownFormatEdit('', 0, 0, 'taskList')
    expect(applyEdit('', empty)).toBe('- [ ] ')
    expect(empty.selectionStart).toBe(6)
    const text = 'a\n\nb'
    expect(applyEdit(text, markdownFormatEdit(text, 0, text.length, 'taskList'))).toBe(
      '- [ ] a\n\n- [ ] b'
    )
  })

  it('styles a whole line whose number the parser reads as paragraph text', () => {
    const text = 'intro\n2. release'
    expect(applyEdit(text, markdownFormatEdit(text, 6, text.length, 'bold'))).toBe(
      'intro\n**2. release**'
    )
  })

  it('keeps a table cell pipe after an even backslash run, and a delimiter row, as table', () => {
    const escaped = '| a\\\\|\n| --- |'
    // In code the cell shows `a\` as it did, its escaping backslash gone.
    expect(applyEdit(escaped, markdownFormatEdit(escaped, 0, escaped.length, 'inlineCode'))).toBe(
      '| `a\\`|\n| --- |'
    )
    const delimiter = '| a |\n| --- |'
    expect(applyEdit(delimiter, markdownFormatEdit(delimiter, 9, 9, 'bold'))).toBe(delimiter)
    expect(applyEdit(delimiter, markdownFormatEdit(delimiter, 3, 3, 'bold'))).toBe(
      '| a**** |\n| --- |'
    )
  })

  it('removes an empty pair at a bare caret only when the last click added it', () => {
    const literal = 'a****b'
    // Typed in, `****` stays; a pair inside it would make no bold either, so none is added.
    expect(applyEdit(literal, markdownFormatEdit(literal, 3, 3, 'bold'))).toBe(literal)
    expect(applyEdit(literal, markdownFormatEdit(literal, 3, 3, 'bold', [], true))).toBe('ab')
    expect(applyEdit('a~~~~b', markdownFormatEdit('a~~~~b', 3, 3, 'strike'))).toBe('a~~~~b')
  })

  it('pads a short row before inserting a column at the header cell', () => {
    const table = '| a | b | c |\n| --- | --- | --- |\n| x |'
    const edit = markdownFormatEdit(table, 10, 10, 'tableInsertColumnRight')
    expect(applyEdit(table, edit)).toBe(
      '| a | b | c |  |\n| --- | --- | --- | --- |\n| x |  |  |  |'
    )
  })

  it('inserts a column before the caret cell', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const edit = markdownFormatEdit(table, 2, 2, 'tableInsertColumnLeft')
    expect(applyEdit(table, edit)).toBe('|  | a | b |\n| --- | --- | --- |\n|  | 1 | 2 |')
  })

  it('inserts a row above a body row, but not above the header', () => {
    const table = '| a |\n| --- |\n| 1 |\n| 2 |'
    expect(applyEdit(table, markdownFormatEdit(table, 15, 15, 'tableInsertRowAbove'))).toBe(
      '| a |\n| --- |\n|  |\n| 1 |\n| 2 |'
    )
    expect(applyEdit(table, markdownFormatEdit(table, 2, 2, 'tableInsertRowAbove'))).toBe(table)
  })

  it('deletes the body row holding the caret', () => {
    const table = '| a |\n| --- |\n| 1 |\n| 2 |'
    const edit = markdownFormatEdit(table, 15, 15, 'tableDeleteRow')
    expect(applyEdit(table, edit)).toBe('| a |\n| --- |\n| 2 |')
  })

  it('deletes the whole table with its line', () => {
    const text = 'x\n| a |\n| --- |\n| 1 |\n\ny'
    const edit = markdownFormatEdit(text, 4, 4, 'tableDelete')
    expect(applyEdit(text, edit)).toBe('x\n\ny')
  })

  it('leaves the header row in place when asked to delete it', () => {
    const table = '| a |\n| --- |\n| 1 |'
    const edit = markdownFormatEdit(table, 2, 2, 'tableDeleteRow')
    expect(applyEdit(table, edit)).toBe(table)
  })
})

describe('markdown formatting keeps what the message says', () => {
  const run = (
    text: string,
    command: MarkdownFormatCommand,
    from = 0,
    to: number = text.length
  ): string => applyEdit(text, markdownFormatEdit(text, from, to, command))

  it('puts the caret inside a cell, so what is typed next stays in the table', () => {
    const typed = (text: string, at: number, command: MarkdownFormatCommand): string => {
      const edit = markdownFormatEdit(text, at, at, command)
      const next = applyEdit(text, edit)
      return `${next.slice(0, edit.selectionStart)}new${next.slice(edit.selectionStart)}`
    }
    const table = '| a |\n| --- |\n| x |'
    expect(typed(table, 16, 'tableInsertRowBelow')).toBe('| a |\n| --- |\n| x |\n| new |')
    expect(typed(table, 16, 'tableInsertColumnRight')).toBe('| a |  |\n| --- | --- |\n| x | new |')
    expect(typed(`${table}\n| y |`, 16, 'tableDeleteRow')).toBe('| a |\n| --- |\n| ynew |')
    const wide = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    expect(typed(wide, 26, 'tableDeleteColumn')).toBe('| b |\n| --- |\n| 2new |')
  })

  it('does not remove characters that only look like markers', () => {
    expect(run('** hello **', 'bold')).toBe('** hello **')
    expect(run('1234567890. account', 'numberedList')).toBe('1. 1234567890. account')
    expect(run('    - literal', 'bulletList')).toBe('    - literal')
    expect(run('`x]y`', 'link')).toBe('[`x]y`](https://)')
  })

  it('escapes what clearing would turn into new syntax', () => {
    expect(run('_a`_`', 'clearFormatting')).toBe('\\_a\\_')
    expect(run('`\\`*hi*', 'clearFormatting', 0, 3)).toBe('\\\\*hi*')
    expect(run('[docs][d]\n\n[d]: https://example.com', 'clearFormatting', 0, 9)).toBe(
      'docs\n\n[d]: https://example.com'
    )
  })

  it('styles the text of a block, never its markers', () => {
    expect(run('# hello', 'bold')).toBe('# **hello**')
    expect(run('- item', 'bold')).toBe('- **item**')
    expect(run('| a |\n| --- |\n| 1 |', 'bold')).toBe('| **a** |\n| --- |\n| **1** |')
    expect(run('#\thello', 'heading2')).toBe('## hello')
    expect(run('## hello ##', 'paragraph')).toBe('hello')
  })

  it('leaves a selection alone when a style would show different text', () => {
    // The bare-address pass leaves nodes with no position beside an unmatched bracket.
    expect(run('][https://example.com', 'tableDelete')).toBe('][https://example.com')
    expect(run('| [https://example.com |\n| --- |', 'bold', 2, 22)).toBe(
      '| **[https://example.com** |\n| --- |'
    )
    expect(run('_a\nb_', 'bold', 0, 2)).toBe('_a\nb_')
    expect(run('## > quoted', 'bold')).toBe('## **> quoted**')
  })

  it('leaves HTML in a container and the inside of a code span alone', () => {
    const html = '> <div>\n> ## literal\n> </div>'
    expect(run(html, 'paragraph', 12, 12)).toBe(html)
    expect(run('`alpha\nbeta`', 'heading1', 8, 8)).toBe('`alpha\nbeta`')
    expect(run('`alpha\nbeta`', 'bulletList', 8, 8)).toBe('`alpha\nbeta`')
  })

  it('toggles off markers written with a tab or without a space', () => {
    expect(run('-\titem', 'bulletList')).toBe('item')
    expect(run('1.\titem', 'numberedList')).toBe('item')
    expect(run('>note', 'quote')).toBe('note')
    expect(run('- [x]\titem', 'taskList')).toBe('item')
  })

  it('moves what an item holds out with its marker', () => {
    const nested = '10. parent\n\n    | a |\n    | --- |\n    | x |'
    expect(run(nested, 'numberedList', 0, 10)).toBe('parent\n\n| a |\n| --- |\n| x |')
    expect(run('- [ ] task\n  more', 'taskList', 0, 10)).toBe('task\nmore')
  })

  it('starts a list again from 1 after the largest number a marker may have', () => {
    expect(run('999999999. a\nb', 'numberedList', 13, 14)).toBe('999999999. a\n1. b')
  })

  it('reads the table around a bare carriage return', () => {
    const text = 'intro\rtext\n\n| a |\n| --- |'
    const delimiter = text.length - 2
    expect(run(text, 'tableDelete', delimiter, delimiter)).toBe('intro\rtext\n\n')
  })
})
