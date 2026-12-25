// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { parseMarkdownPreviewDocument } from '../document-worker/markdown-preview-document-tree'
import { MarkdownPreviewBody } from '../render-tree/MarkdownPreviewBody'
import {
  findMarkdownPreviewAnchorElement,
  resolveMarkdownPreviewAnchorId
} from './markdown-preview-anchor-navigation'

const CONTENT = '[Setup](#setup)\n\n<a name="setup"></a>\n\n## Getting started\n'

it('finds the <a name> target of a same-page link', () => {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(<MarkdownPreviewBody content={CONTENT} components={{}} />)

  expect(findMarkdownPreviewAnchorElement(root, 'setup')?.getAttribute('name')).toBe(
    'user-content-setup'
  )
})

it('finds the <a name> target in the large-document preview', () => {
  const anchors = parseMarkdownPreviewDocument(CONTENT).document.blocks.flatMap(
    (block) => block.anchors
  )

  expect(resolveMarkdownPreviewAnchorId('setup', (id) => anchors.includes(id))).toBe(
    'user-content-setup'
  )
})
