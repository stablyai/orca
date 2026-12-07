// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { Editor, Node } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { undo } from '@tiptap/pm/history'
import { afterEach, describe, expect, it } from 'vitest'
import { useRichMarkdownSearch } from './useRichMarkdownSearch'

// A read-only inline atom whose text is searchable, like a composer file chip.
const Chip = Node.create({
  name: 'chip',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ token: { default: '' } }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => ['span', { 'data-chip': node.attrs.token }]
})

const editors: Editor[] = []
afterEach(() => {
  cleanup()
  editors.splice(0).forEach((editor) => editor.destroy())
})

/** `cat <chip cat> cat end`: two plain matches around one inside a read-only chip. */
async function setup() {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, Chip],
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'cat ' },
            { type: 'chip', attrs: { token: 'cat' } },
            { type: 'text', text: ' cat end' }
          ]
        }
      ]
    }
  })
  editors.push(editor)
  const hook = renderHook(() =>
    useRichMarkdownSearch({
      editor,
      rootRef: { current: null },
      scrollContainerRef: { current: null }
    })
  )
  act(() => hook.result.current.openReplace())
  act(() => {
    hook.result.current.searchActions.setSearchQuery('cat')
    hook.result.current.searchActions.setReplaceQuery('dog')
  })
  await waitFor(() => expect(hook.result.current.searchState.matchCount).toBe(3))
  return { editor, hook }
}

function chipTokens(editor: Editor): string[] {
  const tokens: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'chip') {
      tokens.push(node.attrs.token)
    }
  })
  return tokens
}

describe('useRichMarkdownSearch replace with a read-only match', () => {
  it('replaces an active plain match and leaves an active chip match alone', async () => {
    const { editor, hook } = await setup()
    expect(hook.result.current.searchState.replaceCurrentDisabled).toBe(false)

    act(() => hook.result.current.searchActions.replaceCurrentMatch())
    expect(editor.getText()).toBe('dog cat cat end')
    // The next match is the chip's.
    await waitFor(() => expect(hook.result.current.searchState.replaceCurrentDisabled).toBe(true))

    act(() => hook.result.current.searchActions.replaceCurrentMatch())
    expect(editor.getText()).toBe('dog cat cat end')
    expect(chipTokens(editor)).toEqual(['cat'])
  })

  it('replaces every plain match, skipping the chip, in one undo step', async () => {
    const { editor, hook } = await setup()
    expect(hook.result.current.searchState.replaceAllDisabled).toBe(false)

    act(() => hook.result.current.searchActions.replaceAllMatches())
    expect(editor.getText()).toBe('dog cat dog end')
    expect(chipTokens(editor)).toEqual(['cat'])

    undo(editor.state, editor.view.dispatch)
    expect(editor.getText()).toBe('cat cat cat end')
  })
})
