// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { nativeChatNotesImageName, nativeChatUniqueNotesImageName } from './native-chat-media-notes'
import { sanitizeAgentSessionAttachmentName } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  nativeChatAnnotateReason,
  nativeChatNotesCloseBlockedText
} from './native-chat-notes-reasons'
import {
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaViewportKey
} from './native-chat-media-viewport-keys'
import {
  useNativeChatMediaViewerFocus,
  type NativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'

beforeEach(() => {
  clearNativeChatComposerDraftsForTests()
})

it('names a copy of a marked copy by generation, never -notes-notes', () => {
  expect(nativeChatNotesImageName('dashboard.png', undefined)).toBe('dashboard-notes.png')
  expect(nativeChatNotesImageName('dashboard-notes.png', undefined)).toBe('dashboard-notes-2.png')
  expect(nativeChatNotesImageName('dashboard-notes-2.png', undefined)).toBe('dashboard-notes-3.png')
  // A frame's time reads as the notes text writes it: 1:20 would read as a minute and twenty.
  expect(nativeChatNotesImageName('clip.mov', 1.5)).toBe('clip-0_01s-notes.png')
  expect(nativeChatNotesImageName('clip.mov', 1.5, 1)).toBe('clip-0_01.5s-notes.png')
  expect(nativeChatNotesImageName('clip.mov', 80.25, 2)).toBe('clip-1_20.25s-notes.png')
})

it('a long video name keeps each frame’s time and repeat number through the store’s name limit', () => {
  const name = `${'a'.repeat(200)}.mp4`
  const first = nativeChatNotesImageName(name, 1)
  const second = nativeChatNotesImageName(name, 2)
  const again = nativeChatUniqueNotesImageName(first, new Set([first]))
  const stored = [first, second, again].map(sanitizeAgentSessionAttachmentName)
  // The store keeps each name as given, so every frame's section names its own file.
  expect(stored).toEqual([first, second, again])
  expect(new Set(stored).size).toBe(3)
  expect(first.endsWith('-0_01s-notes.png')).toBe(true)
  expect(again.endsWith('-0_01s-notes-2.png')).toBe(true)
  // Cut on whole characters: a name of wide characters stays valid text.
  const wide = nativeChatNotesImageName(`${'é'.repeat(150)}.mov`, 3)
  expect(sanitizeAgentSessionAttachmentName(wide)).toBe(wide)
  expect(wide.endsWith('-0_03s-notes.png')).toBe(true)
})

it('says why notes wait, by what the message box is doing', () => {
  const reasons = (['unavailable', 'images', 'editing', 'goal', 'command'] as const).map(
    (blocked) => nativeChatNotesCloseBlockedText(translate, blocked)
  )
  expect(new Set(reasons).size).toBe(5)
  expect(reasons[3]).toContain('Goals')
})

it('makes images over 33 megapixels view-only, with a reason', () => {
  expect(nativeChatAnnotateReason(translate, true, { width: 6000, height: 5500 })).toBeNull()
  expect(nativeChatAnnotateReason(translate, true, { width: 7700, height: 4400 })).toContain(
    '33 megapixels'
  )
  expect(nativeChatAnnotateReason(translate, false, undefined)).not.toBeNull()
})

it('Shift+arrow pans a larger step than arrow', () => {
  const steps: number[] = []
  const viewport = document.createElement('div')
  viewport.addEventListener('wheel', (event) => steps.push(event.deltaX))
  const panZoom = {
    zoomBy: () => {},
    fit: () => {},
    isFitted: false,
    canZoomIn: true,
    canZoomOut: true
  }
  for (const shiftKey of [false, true]) {
    handleNativeChatMediaViewportKey(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of the key event.
      {
        key: 'ArrowRight',
        shiftKey,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        target: viewport,
        currentTarget: viewport
      } as unknown as React.KeyboardEvent<HTMLDivElement>,
      { panZoom, annotating: false, onPlace: () => {} }
    )
  }
  expect(steps[1]).toBeGreaterThan(steps[0])
})

it('C and Shift+C keep their meaning with CapsLock on', () => {
  const calls: string[] = []
  const press = (key: string, shiftKey: boolean, annotating: boolean): void =>
    handleNativeChatMediaDialogKey(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of the key event.
      {
        key,
        code: 'KeyC',
        shiftKey,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        target: document.body,
        preventDefault: () => {}
      } as unknown as React.KeyboardEvent<HTMLDivElement>,
      {
        editor: { undo: () => false, redo: () => false },
        annotating,
        canAnnotate: true,
        step: null,
        startAnnotating: () => calls.push('start'),
        finishAnnotating: () => calls.push('finish'),
        togglePanel: () => calls.push('panel')
      }
    )
  // CapsLock inverts the letter's case: C reports 'C' unshifted, Shift+C reports 'c'.
  press('C', false, false)
  press('c', true, true)
  expect(calls).toEqual(['start', 'panel'])
})

it('stepping to another image keeps the opener, and closing returns focus to it', () => {
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const state: NativeChatMediaViewerFocusSession = { opener: null, around: [], bodies: 0 }
  const session = { current: state }
  const event = (): Event => new Event('focus', { cancelable: true })
  // First image: records the opener.
  const first = renderHook(() => useNativeChatMediaViewerFocus(session, () => {}))
  first.result.current.onOpenAutoFocus(event())
  // Step: the next image mounts while focus sits on the page body, then the first unmounts.
  opener.blur()
  const second = renderHook(() => useNativeChatMediaViewerFocus(session, () => {}))
  second.result.current.onOpenAutoFocus(event())
  first.unmount()
  const stepped = event()
  first.result.current.onCloseAutoFocus(stepped)
  expect(stepped.defaultPrevented).toBe(true)
  expect(document.activeElement).not.toBe(opener)
  // Close.
  second.unmount()
  second.result.current.onCloseAutoFocus(event())
  expect(document.activeElement).toBe(opener)
  opener.remove()
})
