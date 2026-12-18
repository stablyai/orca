// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { focusedBrowserPageId, resolveZoomTarget } from './resolve-zoom-target'

describe('resolveZoomTarget', () => {
  it('routes zoom to browser when focus is inside a portaled page menu', () => {
    const menu = document.createElement('div')
    menu.setAttribute('data-browser-page-menu-id', 'preview-1')
    const item = document.createElement('button')
    menu.appendChild(item)
    document.body.appendChild(menu)

    try {
      expect(focusedBrowserPageId(item)).toBe('preview-1')
      expect(
        resolveZoomTarget({
          activeView: 'terminal',
          activeTabType: 'browser',
          activeElement: item
        })
      ).toBe('browser')
    } finally {
      menu.remove()
    }
  })
})
