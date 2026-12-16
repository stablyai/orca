// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDraftZoneDelegate,
  type CarriedDiffCommentDraft,
  type DraftZoneDelegate
} from './diff-comment-view-zone-entry'

function mountDraftZone(restore?: Pick<CarriedDiffCommentDraft, 'focused' | 'selection'>): {
  textarea: HTMLTextAreaElement
  delegate: DraftZoneDelegate
} {
  const dom = document.createElement('div')
  const textarea = document.createElement('textarea')
  textarea.value = 'carried body'
  dom.append(textarea)
  document.body.append(dom)
  const delegate = createDraftZoneDelegate(dom, document.createElement('div'), 1, restore)
  return { textarea, delegate }
}

describe('createDraftZoneDelegate focus', () => {
  afterEach(() => {
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  it.each([false, true])(
    'takes focus and caret back only when the carried draft owned focus (%s)',
    (focused) => {
      const { textarea, delegate } = mountDraftZone({ focused, selection: [2, 4] })
      const setSelectionRange = vi.spyOn(textarea, 'setSelectionRange')
      delegate.focusDraft()
      expect(document.activeElement === textarea).toBe(focused)
      expect(setSelectionRange.mock.calls).toEqual(focused ? [[2, 4]] : [])
    }
  )
})
