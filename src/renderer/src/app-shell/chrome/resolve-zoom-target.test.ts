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

  it('routes zoom to chat when focus is inside a bot item pane across tabs and top-level views', () => {
    const pane = document.createElement('div')
    pane.setAttribute('data-bot-item-pane', '')
    const button = document.createElement('button')
    pane.appendChild(button)
    document.body.appendChild(pane)

    try {
      for (const activeTabType of ['terminal', 'editor', 'browser', 'simulator'] as const) {
        expect(
          resolveZoomTarget({
            activeView: 'terminal',
            activeTabType,
            activeElement: button
          })
        ).toBe('chat')
      }
      for (const activeView of ['tasks', 'settings'] as const) {
        expect(
          resolveZoomTarget({
            activeView,
            activeTabType: 'terminal',
            activeElement: button
          })
        ).toBe('chat')
      }
    } finally {
      pane.remove()
    }
  })

  it('keeps existing ui, editor, and browser resolution when focus is outside a bot item pane', () => {
    const outside = document.createElement('button')
    const browserPane = document.createElement('div')
    browserPane.setAttribute('data-browser-page-pane-id', 'page-1')
    const browserInput = document.createElement('input')
    browserPane.appendChild(browserInput)
    document.body.append(outside, browserPane)

    try {
      expect(
        resolveZoomTarget({
          activeView: 'tasks',
          activeTabType: 'terminal',
          activeElement: outside
        })
      ).toBe('ui')
      expect(
        resolveZoomTarget({
          activeView: 'terminal',
          activeTabType: 'editor',
          activeElement: outside
        })
      ).toBe('editor')
      expect(
        resolveZoomTarget({
          activeView: 'terminal',
          activeTabType: 'browser',
          activeElement: outside
        })
      ).toBe('ui')
      expect(
        resolveZoomTarget({
          activeView: 'terminal',
          activeTabType: 'browser',
          activeElement: browserInput
        })
      ).toBe('browser')
    } finally {
      outside.remove()
      browserPane.remove()
    }
  })
})
