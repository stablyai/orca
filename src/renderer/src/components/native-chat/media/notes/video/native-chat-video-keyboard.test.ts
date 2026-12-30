// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMediaNote, NativeChatNoteMark } from '../native-chat-media-notes'
import {
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaEscape,
  nativeChatNoteCloseFocusTarget,
  shouldSubmitNativeChatNoteKeyDown
} from '../native-chat-media-viewport-keys'
import { nativeChatVideoArrowKeyTarget, nativeChatVideoKeyTarget } from './native-chat-video-seek'

afterEach(() => {
  document.body.innerHTML = ''
})

function makeDialogKeyEvent(
  key: string,
  target: EventTarget,
  overrides: {
    code?: string
    shiftKey?: boolean
    metaKey?: boolean
    ctrlKey?: boolean
    altKey?: boolean
    defaultPrevented?: boolean
  } = {}
) {
  let prevented = overrides.defaultPrevented ?? false
  return {
    key,
    code:
      overrides.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key),
    target,
    shiftKey: overrides.shiftKey ?? false,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    get defaultPrevented() {
      return prevented
    },
    preventDefault() {
      prevented = true
    }
  }
}

function makeEscapeEvent(repeat = false) {
  let prevented = false
  return {
    repeat,
    get defaultPrevented() {
      return prevented
    },
    preventDefault() {
      prevented = true
    }
  }
}

describe('video arrow-key seeking and clamping', () => {
  it('computes 1s and Shift+0.1s seek targets clamped to [0, duration]', () => {
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowLeft',
        shift: false,
        videoTime: 5,
        shownTime: 2,
        duration: 10
      })
    ).toBe(4)

    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: false,
        videoTime: 5,
        shownTime: 2,
        duration: 10
      })
    ).toBe(6)

    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowLeft',
        shift: true,
        videoTime: 5,
        shownTime: 5,
        duration: 10
      })
    ).toBeCloseTo(4.9, 6)

    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: true,
        videoTime: 5,
        shownTime: 5,
        duration: 10
      })
    ).toBeCloseTo(5.1, 6)

    // Clamps cleanly at start and end boundaries
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowLeft',
        shift: false,
        videoTime: 0,
        shownTime: 0,
        duration: 10
      })
    ).toBe(0)
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowLeft',
        shift: false,
        videoTime: 0.4,
        shownTime: 0.4,
        duration: 10
      })
    ).toBe(0)
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: false,
        videoTime: 9.6,
        shownTime: 9.6,
        duration: 10
      })
    ).toBe(10)
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: false,
        videoTime: 10,
        shownTime: 10,
        duration: 10
      })
    ).toBe(10)
  })

  it('returns null for non-arrow keys or invalid/non-finite durations without producing NaN', () => {
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowUp',
        shift: false,
        videoTime: 3,
        shownTime: 3,
        duration: 10
      })
    ).toBeNull()

    for (const duration of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -5
    ]) {
      expect(
        nativeChatVideoArrowKeyTarget({
          key: 'ArrowRight',
          shift: false,
          videoTime: 3,
          shownTime: 3,
          duration
        })
      ).toBeNull()
      expect(
        nativeChatVideoKeyTarget({
          key: 'End',
          shift: false,
          videoTime: 3,
          shownTime: 3,
          duration
        })
      ).toBeNull()
    }

    // Falls back safely when videoTime is undefined or NaN
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: false,
        videoTime: Number.NaN,
        shownTime: 4,
        duration: 10
      })
    ).toBe(5)
    expect(
      nativeChatVideoArrowKeyTarget({
        key: 'ArrowRight',
        shift: false,
        videoTime: undefined,
        shownTime: Number.NaN,
        duration: 10
      })
    ).toBe(1)
  })

  it('seeks with Left/Right on focused player and ignores modifiers, editable fields, and range sliders', () => {
    const viewport = document.createElement('div')
    viewport.tabIndex = 0
    document.body.appendChild(viewport)

    const editor = { undo: vi.fn(() => false), redo: vi.fn(() => false) }
    const seekVideo = vi.fn(() => true)
    const togglePlay = vi.fn()
    const baseOptions = {
      editor,
      annotating: false,
      canAnnotate: true,
      step: null,
      startAnnotating: vi.fn(),
      pauseForAnnotate: vi.fn(),
      finishAnnotating: vi.fn(),
      togglePanel: vi.fn(),
      togglePlay,
      seekVideo
    }

    // Focused player seeks backward and forward and prevents default
    const leftEvent = makeDialogKeyEvent('ArrowLeft', viewport)
    handleNativeChatMediaDialogKey(leftEvent, baseOptions)
    expect(seekVideo).toHaveBeenCalledWith('ArrowLeft', false)
    expect(leftEvent.defaultPrevented).toBe(true)

    const shiftRightEvent = makeDialogKeyEvent('ArrowRight', viewport, { shiftKey: true })
    handleNativeChatMediaDialogKey(shiftRightEvent, baseOptions)
    expect(seekVideo).toHaveBeenCalledWith('ArrowRight', true)
    expect(shiftRightEvent.defaultPrevented).toBe(true)

    // Modifier chords are never intercepted
    seekVideo.mockClear()
    for (const mods of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      const modEvent = makeDialogKeyEvent('ArrowLeft', viewport, mods)
      handleNativeChatMediaDialogKey(modEvent, baseOptions)
      expect(seekVideo).not.toHaveBeenCalled()
      expect(modEvent.defaultPrevented).toBe(false)
    }

    // Editable targets and native range sliders keep their own arrow/space/c keys
    const textarea = document.createElement('textarea')
    const textInput = document.createElement('input')
    textInput.type = 'text'
    const rangeSlider = document.createElement('input')
    rangeSlider.type = 'range'
    const select = document.createElement('select')
    const contentEditable = document.createElement('div')
    contentEditable.setAttribute('contenteditable', 'true')
    const editableChild = document.createElement('span')
    contentEditable.appendChild(editableChild)
    const plainTextEditable = document.createElement('div')
    plainTextEditable.setAttribute('contenteditable', 'plaintext-only')
    const nonEditable = document.createElement('div')
    nonEditable.setAttribute('contenteditable', 'false')
    document.body.append(
      textarea,
      textInput,
      rangeSlider,
      select,
      contentEditable,
      plainTextEditable,
      nonEditable
    )

    for (const target of [
      textarea,
      textInput,
      rangeSlider,
      select,
      contentEditable,
      editableChild,
      plainTextEditable
    ]) {
      for (const key of ['ArrowLeft', 'ArrowRight', ' ', 'c']) {
        const event = makeDialogKeyEvent(key, target)
        handleNativeChatMediaDialogKey(event, baseOptions)
        expect(event.defaultPrevented).toBe(false)
      }
    }
    expect(seekVideo).not.toHaveBeenCalled()
    expect(togglePlay).not.toHaveBeenCalled()
    expect(baseOptions.startAnnotating).not.toHaveBeenCalled()

    // contenteditable="false" is not editable and still allows arrow seeking
    const nonEditableEvent = makeDialogKeyEvent('ArrowRight', nonEditable)
    handleNativeChatMediaDialogKey(nonEditableEvent, baseOptions)
    expect(seekVideo).toHaveBeenCalledWith('ArrowRight', false)
    expect(nonEditableEvent.defaultPrevented).toBe(true)
    seekVideo.mockClear()

    // Gallery stepping on images takes precedence over seekVideo and C still toggles off
    const previous = vi.fn()
    const next = vi.fn()
    const finishAnnotating = vi.fn()
    const imageArrow = makeDialogKeyEvent('ArrowRight', viewport)
    handleNativeChatMediaDialogKey(imageArrow, {
      ...baseOptions,
      annotating: true,
      pauseForAnnotate: null,
      finishAnnotating,
      step: { previous, next }
    })
    expect(next).toHaveBeenCalledTimes(1)
    expect(seekVideo).not.toHaveBeenCalled()
    expect(imageArrow.defaultPrevented).toBe(true)

    const imageToggleC = makeDialogKeyEvent('c', viewport)
    handleNativeChatMediaDialogKey(imageToggleC, {
      ...baseOptions,
      annotating: true,
      pauseForAnnotate: null,
      finishAnnotating,
      step: null
    })
    expect(finishAnnotating).toHaveBeenCalledTimes(1)
    expect(imageToggleC.defaultPrevented).toBe(true)

    // Already-handled events (e.g. zoomed pan or slider handler) never double-seek
    const handledEvent = makeDialogKeyEvent('ArrowRight', viewport, { defaultPrevented: true })
    handleNativeChatMediaDialogKey(handledEvent, baseOptions)
    expect(seekVideo).not.toHaveBeenCalled()

    // Non-seekable video returns false from seekVideo and does not preventDefault
    const unseekableEvent = makeDialogKeyEvent('ArrowRight', viewport)
    handleNativeChatMediaDialogKey(unseekableEvent, {
      ...baseOptions,
      seekVideo: () => false
    })
    expect(unseekableEvent.defaultPrevented).toBe(false)

    // Space on a toolbar button activates that button rather than toggling playback
    const toolbarButton = document.createElement('button')
    document.body.appendChild(toolbarButton)
    const spaceOnButton = makeDialogKeyEvent(' ', toolbarButton)
    handleNativeChatMediaDialogKey(spaceOnButton, baseOptions)
    expect(togglePlay).not.toHaveBeenCalled()
    expect(spaceOnButton.defaultPrevented).toBe(false)
  })

  it('skips arrow seeking when focus is inside [data-native-chat-note-box] while keeping player seeking intact', () => {
    const viewport = document.createElement('div')
    viewport.tabIndex = 0
    const noteBox = document.createElement('div')
    noteBox.dataset.nativeChatNoteBox = ''
    const discardButton = document.createElement('button')
    discardButton.type = 'button'
    discardButton.setAttribute('aria-label', 'Discard note 1')
    const saveButton = document.createElement('button')
    saveButton.type = 'button'
    saveButton.setAttribute('aria-label', 'Save note')
    noteBox.append(discardButton, saveButton)
    document.body.append(viewport, noteBox)

    const canMove = vi.fn(() => true)
    const seekVideo = vi.fn(() => {
      canMove()
      return true
    })
    const togglePlay = vi.fn()
    const options = {
      editor: { undo: vi.fn(() => false), redo: vi.fn(() => false) },
      annotating: true,
      canAnnotate: true,
      step: null,
      startAnnotating: vi.fn(),
      pauseForAnnotate: vi.fn(),
      finishAnnotating: vi.fn(),
      togglePanel: vi.fn(),
      togglePlay,
      seekVideo
    }

    // Repro: Tab to Discard (or Save) inside the open note box, press Right/Left, then Space
    discardButton.focus()
    for (const target of [discardButton, saveButton, noteBox]) {
      for (const key of ['ArrowRight', 'ArrowLeft']) {
        const event = makeDialogKeyEvent(key, target)
        handleNativeChatMediaDialogKey(event, options)
        expect(event.defaultPrevented).toBe(false)
      }
    }
    expect(seekVideo).not.toHaveBeenCalled()
    expect(canMove).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(discardButton)

    // Space still activates the focused Discard button instead of resuming playback
    const spaceOnDiscard = makeDialogKeyEvent(' ', discardButton)
    handleNativeChatMediaDialogKey(spaceOnDiscard, options)
    expect(togglePlay).not.toHaveBeenCalled()
    expect(spaceOnDiscard.defaultPrevented).toBe(false)

    // Outside [data-native-chat-note-box], arrow seeking still works on the video viewport
    viewport.focus()
    const seekRight = makeDialogKeyEvent('ArrowRight', viewport)
    handleNativeChatMediaDialogKey(seekRight, options)
    expect(seekVideo).toHaveBeenCalledWith('ArrowRight', false)
    expect(canMove).toHaveBeenCalledTimes(1)
    expect(seekRight.defaultPrevented).toBe(true)
  })
})

describe('video note keyboard review loop', () => {
  it('submits on plain Enter but ignores Shift+Enter, modifier Enter, and IME composition', () => {
    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false
      })
    ).toBe(true)

    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: false
      })
    ).toBe(false)

    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: true
      })
    ).toBe(false)

    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: true
      })
    ).toBe(false)

    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        nativeEvent: { isComposing: true }
      })
    ).toBe(false)

    expect(
      shouldSubmitNativeChatNoteKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        keyCode: 229
      })
    ).toBe(false)
  })

  it('returns focus to the video viewport on note close while keeping image note badge focus', () => {
    const viewport = document.createElement('div')
    viewport.tabIndex = 0
    const badge = document.createElement('button')
    badge.dataset.nativeChatNote = 'note-1'
    viewport.appendChild(badge)
    document.body.appendChild(viewport)

    expect(nativeChatNoteCloseFocusTarget({ isVideo: true, viewport, noteId: 'note-1' })).toBe(
      viewport
    )
    expect(nativeChatNoteCloseFocusTarget({ isVideo: false, viewport, noteId: 'note-1' })).toBe(
      badge
    )
    expect(nativeChatNoteCloseFocusTarget({ isVideo: false, viewport, noteId: 'missing' })).toBe(
      viewport
    )
  })

  it('runs the full two-frame C -> mark -> type -> Enter -> Space loop without pressing Esc', () => {
    const viewport = document.createElement('div')
    viewport.tabIndex = 0
    document.body.appendChild(viewport)
    viewport.focus()

    let playing = true
    let annotating = false
    let currentTime = 2
    const duration = 20
    const savedNotes: NativeChatMediaNote[] = []
    let openTextarea: HTMLTextAreaElement | null = null
    let pendingId: string | null = null

    const editor = {
      undo: () => false,
      redo: () => false,
      status: null,
      setStatus: () => {},
      get pending() {
        const mark: NativeChatNoteMark = { kind: 'pin', x: 0.5, y: 0.5 }
        return pendingId
          ? { id: pendingId, number: savedNotes.length + 1, text: '', mark, time: currentTime }
          : null
      },
      editing: null,
      keepDraft: (): readonly NativeChatMediaNote[] => {
        if (pendingId && openTextarea && openTextarea.value.trim()) {
          const mark: NativeChatNoteMark = { kind: 'pin', x: 0.5, y: 0.5 }
          savedNotes.push({
            id: pendingId,
            number: savedNotes.length + 1,
            time: currentTime,
            text: openTextarea.value.trim(),
            mark
          })
        }
        pendingId = null
        openTextarea?.remove()
        openTextarea = null
        return savedNotes
      }
    }

    const markFrame = (id: string) => {
      playing = false
      pendingId = id
      const badge = document.createElement('button')
      badge.dataset.nativeChatNote = id
      viewport.appendChild(badge)

      const textarea = document.createElement('textarea')
      document.body.appendChild(textarea)
      textarea.focus()
      openTextarea = textarea
    }

    const dialogOptions = () => ({
      editor,
      annotating,
      canAnnotate: true,
      step: null,
      startAnnotating: () => {
        annotating = true
        playing = false
        viewport.focus()
      },
      pauseForAnnotate: () => {
        playing = false
        viewport.focus()
      },
      finishAnnotating: () => {
        editor.keepDraft()
        annotating = false
        viewport.focus()
      },
      togglePanel: () => {},
      togglePlay: () => {
        playing = !playing
      },
      seekVideo: (key: 'ArrowLeft' | 'ArrowRight', shift: boolean) => {
        const next = nativeChatVideoArrowKeyTarget({
          key,
          shift,
          videoTime: currentTime,
          shownTime: currentTime,
          duration
        })
        if (next === null) {
          return false
        }
        currentTime = next
        return true
      }
    })

    const submitOpenNote = () => {
      expect(openTextarea).not.toBeNull()
      const enterEvent = {
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false
      }
      expect(shouldSubmitNativeChatNoteKeyDown(enterEvent)).toBe(true)
      const noteId = pendingId ?? undefined
      editor.keepDraft()
      nativeChatNoteCloseFocusTarget({ isVideo: true, viewport, noteId })?.focus()
    }

    // Frame 1: seek with arrows, then C -> mark -> type -> Enter -> Space
    handleNativeChatMediaDialogKey(
      makeDialogKeyEvent('ArrowRight', document.activeElement!),
      dialogOptions()
    )
    expect(currentTime).toBe(3)

    handleNativeChatMediaDialogKey(
      makeDialogKeyEvent('c', document.activeElement!),
      dialogOptions()
    )
    expect(annotating).toBe(true)
    expect(playing).toBe(false)

    markFrame('note-1')
    expect(document.activeElement).toBe(openTextarea)

    // While typing in the note textarea, arrows, Space, and C remain text-editor keys
    openTextarea!.value = 'First frame note'
    for (const key of ['ArrowLeft', 'ArrowRight', ' ', 'c']) {
      const typingEvent = makeDialogKeyEvent(key, openTextarea!)
      handleNativeChatMediaDialogKey(typingEvent, dialogOptions())
      expect(typingEvent.defaultPrevented).toBe(false)
    }
    expect(playing).toBe(false)
    expect(currentTime).toBe(3)

    // Enter saves note 1, keeps video paused on frame 1, and focuses viewport (not badge!)
    submitOpenNote()
    expect(savedNotes.map(({ id, time, text }) => ({ id, time, text }))).toEqual([
      { id: 'note-1', time: 3, text: 'First frame note' }
    ])
    expect(playing).toBe(false)
    expect(document.activeElement).toBe(viewport)

    // Space immediately resumes playback without pressing Esc or clicking
    const resume1 = makeDialogKeyEvent(' ', document.activeElement!)
    handleNativeChatMediaDialogKey(resume1, dialogOptions())
    expect(resume1.defaultPrevented).toBe(true)
    expect(playing).toBe(true)

    // Frame 2: advance playhead, then repeat C -> mark -> type -> Enter -> Space
    currentTime = 9
    const secondC = makeDialogKeyEvent('c', document.activeElement!)
    handleNativeChatMediaDialogKey(secondC, dialogOptions())
    expect(secondC.defaultPrevented).toBe(true)
    expect(annotating).toBe(true)
    expect(playing).toBe(false)

    markFrame('note-2')
    openTextarea!.value = 'Second frame note'
    submitOpenNote()
    expect(savedNotes.map(({ id, time, text }) => ({ id, time, text }))).toEqual([
      { id: 'note-1', time: 3, text: 'First frame note' },
      { id: 'note-2', time: 9, text: 'Second frame note' }
    ])
    expect(playing).toBe(false)
    expect(document.activeElement).toBe(viewport)

    const resume2 = makeDialogKeyEvent(' ', document.activeElement!)
    handleNativeChatMediaDialogKey(resume2, dialogOptions())
    expect(resume2.defaultPrevented).toBe(true)
    expect(playing).toBe(true)

    // Esc while typing a third note closes the note and restores focus to the viewport
    handleNativeChatMediaDialogKey(
      makeDialogKeyEvent('c', document.activeElement!),
      dialogOptions()
    )
    markFrame('note-3')
    openTextarea!.value = 'Kept on Esc'
    handleNativeChatMediaEscape(makeEscapeEvent(), {
      editor,
      annotating,
      hideList: null,
      focusMedia: () =>
        nativeChatNoteCloseFocusTarget({ isVideo: true, viewport, noteId: 'note-3' })?.focus(),
      finishAnnotating: dialogOptions().finishAnnotating,
      close: () => {}
    })
    expect(document.activeElement).toBe(viewport)
    expect(playing).toBe(false)

    // Esc again exits annotation mode and keeps focus on the player
    handleNativeChatMediaEscape(makeEscapeEvent(), {
      editor,
      annotating,
      hideList: null,
      focusMedia: () => viewport.focus(),
      finishAnnotating: dialogOptions().finishAnnotating,
      close: () => {}
    })
    expect(annotating).toBe(false)
    expect(document.activeElement).toBe(viewport)
  })
})
