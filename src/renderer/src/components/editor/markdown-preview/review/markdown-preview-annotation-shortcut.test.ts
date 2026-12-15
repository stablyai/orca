// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  getMarkdownAnnotationSelectedText,
  resolveMarkdownPreviewAddReviewNoteKey
} from './markdown-preview-annotation-shortcut'

function renderPreview(): { root: HTMLElement; block: HTMLElement; text: Node } {
  const root = document.createElement('div')
  root.innerHTML =
    '<div data-annotation-block-key="p:3-3"><p>First one. Second one. Third one.</p>' +
    '<div class="markdown-annotation-controls"><span>Saved note</span></div></div>' +
    '<div data-annotation-block-key="p:5-5"><p>Next block.</p></div>'
  document.body.append(root)
  const block = root.querySelector<HTMLElement>('[data-annotation-block-key="p:3-3"]')!
  return { root, block, text: block.querySelector('p')!.firstChild! }
}

function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

describe('getMarkdownAnnotationSelectedText', () => {
  it('quotes a sentence selected inside the block', () => {
    const { block, text } = renderPreview()
    const selection = select(text, 11, text, 22)
    expect(getMarkdownAnnotationSelectedText(block, selection)).toBe('Second one.')
  })

  it('falls back when the selection leaves the block or sits in its note cards', () => {
    const { root, block, text } = renderPreview()
    const nextText = root.querySelector('[data-annotation-block-key="p:5-5"] p')!.firstChild!
    expect(getMarkdownAnnotationSelectedText(block, select(text, 11, nextText, 4))).toBeUndefined()
    const cardText = block.querySelector('.markdown-annotation-controls span')!.firstChild!
    expect(
      getMarkdownAnnotationSelectedText(block, select(cardText, 0, cardText, 5))
    ).toBeUndefined()
  })

  it('falls back when the selection crosses a nested block note card', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-annotation-block-key="blockquote:1-3"><blockquote>' +
      '<div data-annotation-block-key="p:1-1"><p>First.</p>' +
      '<div class="markdown-annotation-controls"><span>Saved note</span></div></div>' +
      '<div data-annotation-block-key="p:3-3"><p>Second.</p></div>' +
      '</blockquote></div>'
    document.body.append(root)
    const outer = root.querySelector('[data-annotation-block-key="blockquote:1-3"]')!
    const [first, second] = Array.from(root.querySelectorAll('p'), (p) => p.firstChild!)
    expect(getMarkdownAnnotationSelectedText(outer, select(first, 0, second, 7))).toBeUndefined()
  })
})

describe('resolveMarkdownPreviewAddReviewNoteKey', () => {
  it('opens the selected block with the selected text', () => {
    const { root, text } = renderPreview()
    const selection = select(text, 11, text, 22)
    const result = resolveMarkdownPreviewAddReviewNoteKey({
      event: {
        key: 'a',
        code: 'KeyA',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
        repeat: false
      },
      platform: 'darwin',
      targetInsidePreview: true,
      markdownAnnotationsEnabled: true,
      activeAnnotationBlockKey: null,
      root,
      selection
    })
    expect(result).toEqual({ action: 'open', blockKey: 'p:3-3', selectedText: 'Second one.' })
  })
})
