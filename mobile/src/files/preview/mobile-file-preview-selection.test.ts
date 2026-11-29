// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { buildMobileFilePreviewBlocks } from './mobile-file-preview-blocks'
import {
  reconstructMobileFilePreviewSelectionText,
  selectionIntersectsPreviewSource
} from './mobile-file-preview-selection'

function buildVirtualPreviewDom(lines: string[], mountedIndices: number[], noteText?: string) {
  document.body.innerHTML = ''
  const outside = document.createElement('div')
  outside.textContent = 'outside chrome'
  document.body.appendChild(outside)

  const root = document.createElement('div')
  document.body.appendChild(root)

  let noteEl: HTMLElement | null = null
  if (noteText !== undefined) {
    noteEl = document.createElement('div')
    noteEl.dataset.sourceNote = 'true'
    noteEl.textContent = noteText
    root.appendChild(noteEl)
  }

  const track = document.createElement('div')
  track.dataset.sourceTrack = 'true'
  root.appendChild(track)

  const source = buildMobileFilePreviewBlocks(lines.join('\n'), null, false)
  const blockEls = new Map<number, HTMLElement>()
  for (const index of mountedIndices) {
    const entry = source.blocks[index]
    const wrapper = document.createElement('div')
    const el = document.createElement('div')
    el.dataset.sourceBlock = String(index)
    el.textContent = source.text.slice(entry.start, entry.end)
    wrapper.appendChild(el)
    track.appendChild(wrapper)
    blockEls.set(index, el)
  }
  return { outside, root, noteEl, track, source, blockEls }
}

describe('mobile-file-preview-selection', () => {
  const lines = Array.from({ length: 240 }, (_, i) => `line-${i}`)

  it('reconstructs the full source when Select All spans the track or root while blocks are unmounted', () => {
    const { root, track, source } = buildVirtualPreviewDom(lines, [1, 2])
    const selection = document.getSelection()!

    const trackRange = document.createRange()
    trackRange.selectNodeContents(track)
    selection.removeAllRanges()
    selection.addRange(trackRange)
    expect(selectionIntersectsPreviewSource(root, selection)).toBe(true)
    expect(reconstructMobileFilePreviewSelectionText(root, source, selection)).toBe(source.text)

    const rootRange = document.createRange()
    rootRange.selectNodeContents(root)
    selection.removeAllRanges()
    selection.addRange(rootRange)
    expect(selectionIntersectsPreviewSource(root, selection)).toBe(true)
    expect(reconstructMobileFilePreviewSelectionText(root, source, selection)).toBe(source.text)
  })

  it('preserves intervening unmounted source lines when selection starts inside the truncation note', () => {
    const noteText = 'Preview truncated. File size: 1 MB.'
    const { root, noteEl, source, blockEls } = buildVirtualPreviewDom(lines, [2], noteText)
    const block2 = blockEls.get(2)!
    const selection = document.getSelection()!
    const range = document.createRange()
    range.setStart(noteEl!.firstChild!, 8)
    range.setEnd(block2.firstChild!, 6)
    selection.removeAllRanges()
    selection.addRange(range)

    const expectedEnd = source.blocks[2].start + 6
    expect(reconstructMobileFilePreviewSelectionText(root, source, selection)).toBe(
      `${noteText.slice(8)}\n${source.text.slice(0, expectedEnd)}`
    )
  })

  it('tracks single-block selections and leaves selections outside the preview untouched', () => {
    const { outside, root, source, blockEls } = buildVirtualPreviewDom(['const a = 1;'], [0])
    const block0 = blockEls.get(0)!
    const selection = document.getSelection()!

    const singleRange = document.createRange()
    singleRange.setStart(block0.firstChild!, 0)
    singleRange.setEnd(block0.firstChild!, 5)
    selection.removeAllRanges()
    selection.addRange(singleRange)
    expect(selectionIntersectsPreviewSource(root, selection)).toBe(true)

    const outsideRange = document.createRange()
    outsideRange.selectNodeContents(outside)
    selection.removeAllRanges()
    selection.addRange(outsideRange)
    expect(selectionIntersectsPreviewSource(root, selection)).toBe(false)
    expect(reconstructMobileFilePreviewSelectionText(root, source, selection)).toBeNull()
  })
})
