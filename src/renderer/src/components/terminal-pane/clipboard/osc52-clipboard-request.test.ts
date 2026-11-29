import { describe, expect, it } from 'vitest'
import { createOsc52OscHandler } from '../../../../../shared/terminal/clipboard/osc52-clipboard'
import { createClipboardWriteSequence } from '../../../../../shared/clipboard/clipboard-write-sequence'
import { createOsc52ClipboardNotes, type Osc52ClipboardNote } from './osc52-clipboard-notes'

const osc52 = (text: string): string => `c;${btoa(text)}`
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function terminal(gesture: { recent: boolean }) {
  const sequence = createClipboardWriteSequence()
  const slot: { note: Osc52ClipboardNote | null } = { note: null }
  const notes = createOsc52ClipboardNotes({
    sequence: sequence.snapshot,
    screen: { show: (note) => (slot.note = note), dismiss: () => (slot.note = null) },
    writeText: async () => {}
  })
  const handle = createOsc52OscHandler({
    getSettingEnabled: () => true,
    getReplaying: () => false,
    // A clipboard that refuses everything, behind the numbered bridge.
    writeClipboardText: (text) =>
      sequence.track(() => Promise.reject(new Error(`refused ${text.length}`))),
    getUserInitiated: () => gesture.recent,
    onWriteDispatched: (write) => {
      const note = notes.dispatched({ ...write, isWeb: false, seq: sequence.snapshot().dispatched })
      return { onSucceeded: note.succeeded, onFailed: () => note.failed('busy') }
    }
  })
  return { handle, slot }
}

describe('OSC 52 request handling', () => {
  it('judges the gesture when the request arrives, and keeps it with the coalesced text', async () => {
    const gesture = { recent: false }
    const { handle, slot } = terminal(gesture)
    handle(osc52('first'))
    gesture.recent = true
    handle(osc52('second'))
    // The gesture window closing before the write is flushed must not change the verdict.
    gesture.recent = false
    await settle()
    expect(slot.note).toMatchObject({ text: 'second', userInitiated: true })
  })

  it('stays quiet when the request arrived with no recent gesture', async () => {
    const gesture = { recent: false }
    const { handle, slot } = terminal(gesture)
    handle(osc52('agent'))
    gesture.recent = true
    await settle()
    expect(slot.note).toBeNull()
  })
})
