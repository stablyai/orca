// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function createEditor(content: string): Editor {
  return new Editor({
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown'
  })
}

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

it('makes a task of the bullet a checkbox is typed in, keeping its children and neighbors', () => {
  const editor = createEditor('- Plan\n- Ship\n  - Tag\n-')
  try {
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize - 3)
    type(editor, '[ ] Announce')
    editor.commands.setTextSelection(11)
    type(editor, '[x] ')
    expect(editor.getMarkdown().trimEnd()).toBe('- Plan\n\n- [x] Ship\n  - Tag\n- [ ] Announce')
    editor.commands.undoInputRule()
    expect(editor.getMarkdown().trimEnd()).toBe('- Plan\n- \\[x\\] Ship\n  - Tag\n\n- [ ] Announce')
  } finally {
    editor.destroy()
  }
})

it('makes a task of a bullet nested under one that starts with a heading, keeping the heading', () => {
  const editor = createEditor('- # Release\n  - Tag')
  try {
    editor.commands.setTextSelection(editor.state.doc.content.size - 'Tag'.length - 5)
    type(editor, '[ ] ')
    expect(editor.getMarkdown().trimEnd()).toBe('- \n  # Release\n  - [ ] Tag')
  } finally {
    editor.destroy()
  }
})

it('keeps a real task below a bullet with a bare checkbox', () => {
  const editor = createEditor('- [ ]\n- [x] Later')
  try {
    const { doc } = editor.state
    expect(doc.children.map(({ type }) => type.name)).toEqual(['bulletList', 'taskList'])
    expect(doc.child(1).child(0).attrs.checked).toBe(true)
  } finally {
    editor.destroy()
  }
})

it('keeps the ticks of a checklist pasted from a web page', () => {
  const box = (checked = '') =>
    `<input type="checkbox" id="" disabled="" class="task-list-item-checkbox"${checked}>`
  const done = box(' checked=""')
  const page = `<ul class="contains-task-list">
    <li class="task-list-item">${done} Build</li>
    <li class="task-list-item">${box()} Ship<div class="highlight"><pre>git tag v2</pre></div>
      <ul><li class="task-list-item">${done} Notes</li></ul></li>
    <li>Plain</li>
    <li class="task-list-item"><p>${done} Announce</p></li>
    <ul><li>Blog</li></ul>
  </ul>
  <h2>Steps</h2>
  <ol start="3"><li>${done} Three</li><li>${box()} Four</li></ol>
  <p>Then</p>
  <ol><li>${done} One</li><li>Two</li></ol>
  <p>Last</p>
  <ul><li>${done} Ask</li><p>Other</p><li>${box()} Reply</li></ul>`
  const editor = createEditor('')
  try {
    editor.view.pasteHTML(page)
    const saved = editor.getMarkdown().trimEnd()
    expect(saved).toBe(
      [
        '- [x] Build',
        '- [ ] Ship',
        '  ```',
        '  git tag v2',
        '  ```',
        '  - [x] Notes',
        '',
        '- Plain',
        '',
        '- [x] Announce',
        '  - Blog',
        '',
        '## Steps',
        '',
        '3. [x] Three',
        '4. [ ] Four',
        '',
        'Then',
        '',
        '1. [x] One',
        '2. Two',
        '',
        'Last',
        '',
        '- [x] Ask',
        '',
        '- Other',
        '',
        '- [ ] Reply'
      ].join('\n')
    )
  } finally {
    editor.destroy()
  }
})

it('keeps the ticks of a checklist pasted from Google Docs', () => {
  // The last item has no picture of its box if the selection stops before the end of its line.
  const task = (checked: boolean, content: string, picture = true) =>
    `<li dir="ltr" role="checkbox" aria-checked="${checked}" aria-level="1">${
      picture
        ? '<img src="data:image/png;base64,iVBORw0KGgo=" alt="checked" aria-roledescription="checkbox" />'
        : ''
    }<p dir="ltr" style="display:inline-block" role="presentation">${content}</p></li>`
  const page = `<b style="font-weight:normal;" id="docs-internal-guid-0"><ul>${[
    task(true, '<span style="text-decoration:line-through">Build</span>'),
    task(false, '<span><img src="https://example.com/ship.png" alt="Ship" /></span>'),
    `<ul>${task(true, '<span>Notes</span>')}<li><p><span>Plain</span></p></li></ul>`,
    task(false, '<span>Announ</span>', false)
  ].join('')}</ul></b>`
  const editor = createEditor('')
  try {
    editor.view.pasteHTML(page)
    expect(editor.getMarkdown().trimEnd()).toBe(
      [
        '- [x] ~~Build~~',
        '- [ ] ![Ship](https://example.com/ship.png)',
        '  - [x] Notes',
        '  - Plain',
        '- [ ] Announ'
      ].join('\n')
    )
  } finally {
    editor.destroy()
  }
})
