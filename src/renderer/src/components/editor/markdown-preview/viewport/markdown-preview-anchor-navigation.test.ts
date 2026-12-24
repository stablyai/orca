// @vitest-environment happy-dom

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { parseMarkdownPreviewDocument } from '../document-worker/markdown-preview-document-tree'
import { MarkdownPreviewBody } from '../render-tree/MarkdownPreviewBody'
import {
  findMarkdownPreviewAnchorElement,
  isMarkdownPreviewTopAnchor,
  resolveMarkdownPreviewAnchorId
} from './markdown-preview-anchor-navigation'

it('resolves rendered fragments the same way in the small and large preview paths', () => {
  const content = '## !!!\n\nText[^注释] and[^café]\n\n[^注释]: Note\n\n[^café]: Other\n'
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    createElement(MarkdownPreviewBody, { content, components: {} })
  )
  const fragments = [...host.querySelectorAll('a[href^="#"]')].map((link) =>
    (link.getAttribute('href') ?? '').slice(1)
  )
  const anchors = new Set(
    parseMarkdownPreviewDocument(content).document.blocks.flatMap((block) => block.anchors)
  )

  const small = ['', ...fragments].map((fragment) => {
    const element = findMarkdownPreviewAnchorElement(host, fragment)
    return element ? `${element.tagName}#${element.id}` : null
  })
  const large = ['', ...fragments].map((fragment) =>
    resolveMarkdownPreviewAnchorId(fragment, (id) => anchors.has(id))
  )

  expect(fragments).toEqual([
    'user-content-fn-%E6%B3%A8%E9%87%8A',
    'user-content-fn-caf%C3%A9',
    'user-content-fnref-%E6%B3%A8%E9%87%8A',
    'user-content-fnref-caf%C3%A9'
  ])
  expect(small).toEqual([
    'H2#',
    'LI#user-content-user-content-fn-%E6%B3%A8%E9%87%8A',
    'LI#user-content-user-content-fn-caf%C3%A9',
    'A#user-content-user-content-fnref-%E6%B3%A8%E9%87%8A',
    'A#user-content-user-content-fnref-caf%C3%A9'
  ])
  expect(large).toEqual(small.map((target) => target?.split('#')[1] ?? null))
  expect(['', 'top', 'TOP', '%74op', 'topic'].map(isMarkdownPreviewTopAnchor)).toEqual([
    true,
    true,
    true,
    true,
    false
  ])
})

it('sends an encoded link to the decoded id, not an id spelled with the escapes', () => {
  const content =
    '<h2 id="user-content-café">Decoded</h2>\n\n<h2 id="caf%C3%A9">Escaped</h2>\n\n[go](#user-content-caf%C3%A9)\n'
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    createElement(MarkdownPreviewBody, { content, components: {} })
  )
  const fragment = host.querySelector('a')?.getAttribute('href')?.slice(1) ?? ''

  expect(findMarkdownPreviewAnchorElement(host, fragment)?.textContent).toBe('Decoded')
  expect(findMarkdownPreviewAnchorElement(host, 'caf%25C3%25A9')?.textContent).toBe('Escaped')
})
