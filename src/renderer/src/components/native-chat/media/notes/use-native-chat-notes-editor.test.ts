// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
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
