// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  readGuestShortcutReplayFields,
  routeSendNotesShortcut
} from './browser-annotation-send-shortcut'

describe('send notes shortcut routing', () => {
  const inside = (html: string): Element => {
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.append(host)
    return host.querySelector('[data-target]')!
  }

  it.each([
    ['Monaco', '<div class="monaco-editor"><textarea data-target></textarea></div>'],
    ['the diff editor', '<div class="diff-editor"><div data-target></div></div>'],
    [
      'a rich markdown editor',
      '<div class="rich-markdown-editor" contenteditable="true"><p data-target></p></div>'
    ]
  ])('keeps review notes for focus in %s', (_name, html) => {
    expect(routeSendNotesShortcut({ target: inside(html) })).toBe('review-notes')
  })

  it.each([
    ['an input', '<input data-target />'],
    ['a text area', '<textarea data-target></textarea>'],
    ['editable content', '<div contenteditable="true" data-target></div>']
  ])('ignores the shortcut for focus in %s', (_name, html) => {
    expect(routeSendNotesShortcut({ target: inside(html) })).toBe('ignored')
  })

  it('uses review notes when no browser owns the request, except for a guest request', () => {
    expect(routeSendNotesShortcut({ target: null })).toBe('review-notes')
    expect(routeSendNotesShortcut({ target: null, browserPageId: 'page-9' })).toBe('ignored')
  })

  it('reads guest replay fields and rejects unknown modifiers', () => {
    const event = new KeyboardEvent('keydown')
    expect(readGuestShortcutReplayFields(event)).toEqual({
      browserPageId: undefined,
      doubleTapModifier: undefined
    })
    expect(
      readGuestShortcutReplayFields(
        Object.assign(event, { browserPageId: 'page-1', doubleTapModifier: 'Shift' })
      )
    ).toEqual({ browserPageId: 'page-1', doubleTapModifier: 'Shift' })
    expect(
      readGuestShortcutReplayFields(Object.assign(event, { doubleTapModifier: 'Mod' }))
        .doubleTapModifier
    ).toBeUndefined()
  })
})
