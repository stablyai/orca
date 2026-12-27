// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { handleNativeChatMediaEscape } from './native-chat-media-viewport-keys'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { NativeChatMediaNote } from './native-chat-media-notes'

const SAVED: NativeChatMediaNote[] = [
  { id: 'saved', number: 1, text: 'Saved', mark: { kind: 'pin', x: 0.1, y: 0.1 } }
]

afterEach(cleanup)

/** An editor with one saved note and a new one being typed. */
function typing() {
  const { result } = renderHook(() => useNativeChatNotesEditor({ notes: SAVED }))
  act(() => void result.current.place({ kind: 'pin', x: 0.5, y: 0.5 }))
  act(() => result.current.setDraftText('Half typed'))
  return result
}

const texts = (editor: { notes: readonly NativeChatMediaNote[] }): string[] =>
  editor.notes.map(({ number, text }) => `${number} ${text}`)

it('keeps typed words when another spot or another note is clicked', () => {
  const result = typing()
  act(() => void result.current.place({ kind: 'pin', x: 0.9, y: 0.9 }))
  expect(texts(result.current)).toEqual(['1 Saved', '2 Half typed'])
  expect(result.current.pending?.number).toBe(3)

  act(() => void result.current.open('saved'))
  act(() => result.current.setDraftText('Changed'))
  act(() => void result.current.open(result.current.notes[1]!.id))
  expect(texts(result.current)).toEqual(['1 Changed', '2 Half typed'])
  expect(result.current.draftText).toBe('Half typed')
})

it('brings back the words of a discarded or cleared note with Undo', () => {
  const discarded = typing()
  act(() => discarded.current.discardPending())
  expect(texts(discarded.current)).toEqual(['1 Saved'])
  act(() => void discarded.current.undo())
  expect(texts(discarded.current)).toEqual(['1 Saved', '2 Half typed'])

  const cleared = typing()
  act(() => cleared.current.clear())
  expect(cleared.current.confirmClear).toBe(true)
  expect(cleared.current.draftText).toBe('Half typed')
  act(() => cleared.current.clear('keep'))
  expect(texts(cleared.current)).toEqual([])
  act(() => void cleared.current.undo())
  expect(texts(cleared.current)).toEqual(['1 Saved', '2 Half typed'])
})

it('changes nothing while the notes are being handed off', () => {
  const result = typing()
  act(() => result.current.setLocked(true))
  act(() => {
    result.current.keepDraft()
    result.current.discardPending()
    result.current.clear('drop')
  })
  expect(texts(result.current)).toEqual(['1 Saved'])
  expect(result.current.draftText).toBe('Half typed')
})

it('unwinds Escape one step at a time and keeps the typed words', () => {
  const result = typing()
  let finished = 0
  const escape = (): void =>
    act(() =>
      handleNativeChatMediaEscape(new KeyboardEvent('keydown', { key: 'Escape' }), {
        editor: result.current,
        annotating: true,
        focusMedia: () => {},
        finishAnnotating: () => (finished += 1),
        close: () => {}
      })
    )
  act(() => result.current.clear())
  escape()
  expect(result.current.confirmClear).toBe(false)
  expect(result.current.draftText).toBe('Half typed')
  escape()
  expect(texts(result.current)).toEqual(['1 Saved', '2 Half typed'])
  expect(result.current.pending).toBeNull()
  expect(finished).toBe(0)
  escape()
  expect(finished).toBe(1)
})
