// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  markdownDomScrollTarget,
  readMarkdownDomPosition
} from './markdown-preview-dom-reading-position'

// #71293 (STA-30056) scanned both complete previews on every scrolled draft edit.
it('keeps the visible block across an insertion with bounded source range reads', () => {
  const root = document.createElement('div')
  Object.defineProperty(root, 'clientHeight', { value: 300 })
  root.scrollTop = 1005
  let reads = 0
  function render(lines: string[]): HTMLElement {
    const body = document.createElement('div')
    lines.forEach((_, i) => {
      const block = document.createElement('p')
      block.dataset.sourceLine = String(i * 2 + 1)
      block.dataset.sourceEndLine = String(i * 2 + 1)
      const dataset = block.dataset
      Object.defineProperty(block, 'dataset', {
        get() {
          reads++
          return dataset
        }
      })
      block.getBoundingClientRect = () => new DOMRect(0, i * 20 - root.scrollTop, 100, 20)
      body.append(block)
    })
    return body
  }
  const lines = Array.from({ length: 256 }, (_, i) => `Paragraph ${i}.`)
  const updated = ['Inserted.', ...lines]
  const next = updated.join('\n\n')
  const reading = readMarkdownDomPosition(root, render(lines), lines.join('\n\n'), next)
  expect(markdownDomScrollTarget(root, render(updated), next, reading)).toBe(1025)
  expect(reads).toBeLessThan(40)
})
