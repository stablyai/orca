// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { browserAnnotationDraftKey } from './use-browser-annotation-drafts'
import { useCarriedAnnotationDraftKey } from './use-carried-annotation-draft-key'

afterEach(cleanup)

function saveButton(fullPath: string, selector = 'button#save'): BrowserGrabPayload {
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
      selector,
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

type CarriedProps = {
  owner: string
  annotating: boolean
  pending: BrowserGrabPayload | null
  selected: readonly BrowserGrabPayload[]
}

it('keeps the carried key when removing the first element would collide with an existing draft, and adopts a free key otherwise', () => {
  const elementA = saveButton('body > button#a', 'button#a')
  const elementB = saveButton('body > button#b', 'button#b')
  const elementC = saveButton('body > button#c', 'button#c')
  const keyA = browserAnnotationDraftKey(elementA)
  const keyB = browserAnnotationDraftKey(elementB)
  const keyC = browserAnnotationDraftKey(elementC)
  const savedDraftKeys = new Set([keyA, keyB])
  const initialProps: CarriedProps = {
    owner: 'wt-1\npage-1',
    annotating: true,
    pending: elementA,
    selected: [elementA]
  }

  const { result, rerender } = renderHook(
    ({ owner, annotating, pending, selected }: CarriedProps) =>
      useCarriedAnnotationDraftKey(owner, annotating, pending, selected, (key) =>
        savedDraftKeys.has(key)
      ),
    { initialProps }
  )

  // Carry A's draft into [A, B], then remove A while B already holds its own unsaved draft.
  act(() => {
    result.current.carryDraft(keyA)
  })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [elementA] })
  rerender({
    owner: 'wt-1\npage-1',
    annotating: true,
    pending: elementB,
    selected: [elementA, elementB]
  })
  expect(result.current.pendingDraftKey).toBe(keyA)

  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementB, selected: [elementB] })
  expect(result.current.pendingDraftKey).toBe(keyA)

  // Picking more again after removing A continues carrying keyA onto [B, C].
  act(() => {
    result.current.carryDraft(keyA)
  })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [elementB] })
  rerender({
    owner: 'wt-1\npage-1',
    annotating: true,
    pending: elementC,
    selected: [elementB, elementC]
  })
  expect(result.current.pendingDraftKey).toBe(keyA)

  // Once the card closes, reopening B uses B's own draft key again.
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [] })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementB, selected: [elementB] })
  expect(result.current.pendingDraftKey).toBe(keyB)

  // When the remaining element has no saved draft, removing the first element adopts its key.
  savedDraftKeys.delete(keyB)
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [] })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementA, selected: [elementA] })
  act(() => {
    result.current.carryDraft(keyA)
  })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [elementA] })
  rerender({
    owner: 'wt-1\npage-1',
    annotating: true,
    pending: elementB,
    selected: [elementA, elementB]
  })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementB, selected: [elementB] })
  expect(result.current.pendingDraftKey).toBe(keyB)

  // Retargeting onto an element with a draft stays pinned; retargeting onto a free element adopts its key.
  savedDraftKeys.add(keyA)
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementA, selected: [elementA] })
  expect(result.current.pendingDraftKey).toBe(keyB)
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementC, selected: [elementC] })
  expect(result.current.pendingDraftKey).toBe(keyC)

  // Removing the carried element while the card is closed (selection bar after +) drops the carry.
  savedDraftKeys.add(keyB)
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [] })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementA, selected: [elementA] })
  act(() => {
    result.current.carryDraft(keyA)
  })
  rerender({
    owner: 'wt-1\npage-1',
    annotating: true,
    pending: null,
    selected: [elementA, elementB]
  })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: null, selected: [elementB] })
  rerender({ owner: 'wt-1\npage-1', annotating: true, pending: elementB, selected: [elementB] })
  expect(result.current.pendingDraftKey).toBe(keyB)
})
