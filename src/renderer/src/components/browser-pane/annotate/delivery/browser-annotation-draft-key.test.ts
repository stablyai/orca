import { expect, it } from 'vitest'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { browserAnnotationDraftKey } from './use-browser-annotation-drafts'

function saveButton(fullPath: string): BrowserGrabPayload {
  const rect = { x: 8, y: 8, width: 46, height: 21 }
  return {
    page: {
      sanitizedUrl: 'https://example.test/previews',
      title: 'Previews',
      viewportWidth: 960,
      viewportHeight: 540,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      capturedAt: '2026-12-26T00:00:00.000Z'
    },
    target: {
      tagName: 'button',
      selector: 'button#save',
      fullPath,
      textSnippet: 'Save',
      htmlSnippet: '<button id="save">Save</button>',
      attributes: { id: 'save' },
      accessibility: {
        role: 'button',
        accessibleName: 'Save',
        ariaLabel: null,
        ariaLabelledBy: null
      },
      rectViewport: rect,
      rectPage: rect,
      computedStyles: {
        display: 'inline-block',
        position: 'static',
        width: '46px',
        height: '21px',
        margin: '0px',
        padding: '1px 6px',
        color: 'black',
        backgroundColor: 'white',
        border: 'none',
        borderRadius: '0px',
        fontFamily: 'Arial',
        fontSize: '13px',
        fontWeight: '400',
        lineHeight: 'normal',
        textAlign: 'center',
        zIndex: 'auto'
      }
    },
    ancestorPath: ['body'],
    nearbyText: [],
    screenshot: null
  }
}

it('keeps separate unsent comments for matching controls in sibling frames and the page', () => {
  const desktop = saveButton('iframe#desktop → body > button#save')
  const mobile = saveButton('iframe#mobile → body > button#save')
  const page = saveButton('body > button#save')
  const drafts = new Map([[browserAnnotationDraftKey(desktop), 'Move to the right']])

  expect(drafts.get(browserAnnotationDraftKey(mobile))).toBeUndefined()
  drafts.set(browserAnnotationDraftKey(mobile), 'Use the full width')
  expect(drafts.get(browserAnnotationDraftKey(page))).toBeUndefined()
  expect(drafts.get(browserAnnotationDraftKey(desktop))).toBe('Move to the right')
})
