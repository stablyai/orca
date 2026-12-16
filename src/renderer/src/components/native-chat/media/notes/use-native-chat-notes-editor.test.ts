// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { moveNativeChatNoteMark } from './native-chat-media-notes'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'

afterEach(cleanup)

const mark = { kind: 'pin', x: 0.5, y: 0.5 } as const

it('keeps typed words across matching history until the user reverts to the displayed note', () => {
  const { result } = renderHook(() =>
    useNativeChatNotesEditor({ notes: [{ id: 'n', number: 1, text: 'A', mark }] })
  )
  for (const text of ['B', 'C']) {
    act(() => expect(result.current.open('n')).toBe(true))
    act(() => result.current.setDraftText(text))
    act(() => expect(result.current.commit()).toBe(true))
  }

  act(() => expect(result.current.open('n')).toBe(true))
  act(() => result.current.setDraftText('B'))
  act(() => expect(result.current.undo()).toBe(true))
  expect(result.current.hasUnadded).toBe(true)
  act(() => expect(result.current.undo()).toBe(true))
  expect(result.current.editing?.text).toBe('A')
  expect(result.current.draftText).toBe('B')

  act(() => expect(result.current.redo()).toBe(true))
  act(() => result.current.setDraftText('B '))
  expect(result.current.draftText).toBe('B ')
  expect(result.current.hasUnadded).toBe(false)
  act(() => expect(result.current.undo()).toBe(true))
  expect(result.current.draftText).toBe('A')
})

it('keeps Redo when a saved draft matches the note restored by Undo', () => {
  const { result } = renderHook(() =>
    useNativeChatNotesEditor({ notes: [{ id: 'n', number: 1, text: 'A', mark }] })
  )
  act(() => result.current.open('n'))
  act(() => result.current.setDraftText('B'))
  act(() => result.current.commit())
  act(() => result.current.open('n'))
  act(() => result.current.setDraftText(' A '))
  act(() => result.current.undo())
  act(() => expect(result.current.commit()).toBe(true))
  expect(result.current.editing).toBeNull()
  expect(result.current.canUndo).toBe(false)
  act(() => expect(result.current.redo()).toBe(true))
  expect(result.current.notes[0].text).toBe('B')
})

it('preserves Redo when clamping to the right edge rounds a box’s x from 0.2', () => {
  const edge = { kind: 'box', x: 0.2, y: 0, width: 0.8, height: 0.5 } as const
  const { result } = renderHook(() =>
    useNativeChatNotesEditor({ notes: [{ id: 'n', number: 1, text: 'A', mark: edge }] })
  )
  act(() => result.current.move('n', moveNativeChatNoteMark(edge, -0.1, 0)))
  act(() => expect(result.current.undo()).toBe(true))
  act(() => result.current.move('n', moveNativeChatNoteMark(edge, 0.25, -0.25)))
  expect(result.current.canUndo).toBe(false)
  act(() => expect(result.current.redo()).toBe(true))
  expect(result.current.notes[0].mark.x).toBe(0.1)
})

it('reserves a pending pin’s frame when restoring history, counting the same millisecond once', () => {
  const notes = Array.from({ length: 8 }, (_, index) => ({
    id: String(index + 1),
    number: index + 1,
    time: index + 1,
    text: 'saved',
    mark
  }))
  const { result } = renderHook(() => useNativeChatNotesEditor({ notes }))
  act(() => result.current.remove('8'))
  act(() => expect(result.current.place(mark, 9)).toBe(true))
  act(() => result.current.setDraftText('new'))
  expect(result.current.canApplyRemovalUndo).toBe(false)
  act(() => expect(result.current.undo()).toBe(false))
  act(() => expect(result.current.commit()).toBe(true))
  expect(result.current.notes.map((note) => note.time)).toEqual([1, 2, 3, 4, 5, 6, 7, 9])

  act(() => expect(result.current.undo()).toBe(true))
  act(() => expect(result.current.place(mark, 8.0001)).toBe(true))
  act(() => expect(result.current.redo()).toBe(false))
  act(() => expect(result.current.undo()).toBe(true))
  expect(result.current.pending?.number).toBe(9)
})
