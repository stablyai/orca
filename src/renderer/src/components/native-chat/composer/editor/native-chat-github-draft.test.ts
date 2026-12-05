// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { expect, it } from 'vitest'
import { promptText, promptTextOffset } from './native-chat-prompt-document'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import {
  openingPromptContent,
  promptLeafString,
  promptTextContent
} from './native-chat-prompt-document-text'

it('restores explicit references through text and document drafts without converting fenced examples', () => {
  const text =
    'Fix [Issue #7](https://github.com/acme/app/issues/7)\n```md\n[PR #8](https://github.com/acme/app/pull/8)\n```'
  const document = promptTextContent(text)
  expect(document.content?.[0].content?.[1]).toEqual({
    type: 'nativeChatGitHubReference',
    attrs: {
      token: '[Issue #7](https://github.com/acme/app/issues/7)',
      url: 'https://github.com/acme/app/issues/7'
    }
  })
  expect(document.content?.[2].content).toEqual([
    { type: 'text', text: '[PR #8](https://github.com/acme/app/pull/8)' }
  ])
  const restored = openingPromptContent(JSON.parse(JSON.stringify(document)), text)
  expect(
    restored.content
      ?.map((block) =>
        block.content?.map((node) => promptLeafString(node.type, node.attrs, node.text)).join('')
      )
      .join('\n')
  ).toBe(text)
  expect(restored.content?.[2].content).toEqual([
    { type: 'text', text: '[PR #8](https://github.com/acme/app/pull/8)' }
  ])
})

it('reconciles a picked reference with surrounding edits, undo and a saved draft', () => {
  const token = '[Issue #7](https://github.com/acme/app/issues/7)'
  const picked = promptTextContent(`See ${token} now`)
  const editor = new Editor({ extensions: nativeChatPromptExtensions(), content: picked })
  try {
    const tr = editor.state.tr.insertText('`', 5).insertText('`', 7)
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 8)))
    const quoted = `See \`${token}\` now`
    expect(promptText(editor.state.doc)).toBe(quoted)
    expect(editor.state.doc.firstChild?.textContent).toBe(quoted)
    expect(promptTextOffset(editor.state.doc, editor.state.selection.from)).toBe(quoted.length - 4)

    const restored = editor.schema.nodeFromJSON(openingPromptContent(tr.doc.toJSON(), quoted))
    expect(restored.eq(editor.state.doc)).toBe(true)

    expect(editor.commands.undo()).toBe(true)
    expect(editor.state.doc.eq(editor.schema.nodeFromJSON(picked))).toBe(true)
    expect(editor.commands.redo()).toBe(true)
    expect(editor.state.doc.eq(restored)).toBe(true)
    editor.view.dispatch(editor.state.tr.delete(5, 6).delete(5 + token.length, 6 + token.length))
    expect(editor.state.doc.eq(editor.schema.nodeFromJSON(picked))).toBe(true)
  } finally {
    editor.destroy()
  }
})

it('uses the surrounding draft when reconstructing an inserted range', () => {
  const token = '[Issue #7](https://github.com/acme/app/issues/7)'
  const draft = `Fix ${token}, then show \`${token}\`.`
  const code = draft.lastIndexOf(token)
  expect(promptTextContent(draft.slice(0, code) + token, code).content?.[0].content).toEqual([
    { type: 'text', text: token }
  ])
  expect(promptTextContent(draft, code, code + token.length).content?.[0].content).toEqual([
    { type: 'text', text: token }
  ])
  expect(promptTextContent(draft, 4, 4 + token.length).content?.[0].content).toEqual([
    {
      type: 'nativeChatGitHubReference',
      attrs: { token, url: 'https://github.com/acme/app/issues/7' }
    }
  ])
})

it('reclassifies a reference when editing a letter in the surrounding HTML', () => {
  const token = '[Issue #7](https://github.com/acme/app/issues/7)'
  const draft = `See <coda>${token}</code> here`
  const editor = new Editor({
    extensions: nativeChatPromptExtensions(),
    content: promptTextContent(draft)
  })
  try {
    expect(editor.state.doc.firstChild?.textContent).toBe('See <coda></code> here')
    const letter = 1 + draft.indexOf('a>')
    editor.view.dispatch(editor.state.tr.insertText('e', letter, letter + 1))
    expect(editor.state.doc.firstChild?.textContent).toBe(`See <code>${token}</code> here`)
    expect(promptText(editor.state.doc)).toBe(`See <code>${token}</code> here`)
  } finally {
    editor.destroy()
  }
})

it('restores a reference when a trailing digit invalidates a multiline math span', () => {
  const token = '[Issue #7](https://github.com/acme/app/issues/7)'
  const draft = `$x\n${token}\nmid\nz$`
  const editor = new Editor({
    extensions: nativeChatPromptExtensions(),
    content: promptTextContent(draft)
  })
  try {
    expect(editor.state.doc.child(1).firstChild?.text).toBe(token)
    editor.view.dispatch(editor.state.tr.insertText('2', editor.state.doc.content.size - 1))
    expect(editor.state.doc.child(1).firstChild?.type.name).toBe('nativeChatGitHubReference')
    expect(promptText(editor.state.doc)).toBe(`${draft}2`)
  } finally {
    editor.destroy()
  }
})
