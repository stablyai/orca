import { prepareVideoTabSend } from './video-tab-send'
import { expect, it } from 'vitest'
import {
  forgetVideoNotes,
  readVideoTabNotes,
  rekeyVideoTabNotes,
  saveVideoTabNotes
} from './video-tab-notes'

it('keeps each view’s notes through a rename, then releases only the closed view', () => {
  const mark = { kind: 'pin', x: 0.25, y: 0.5 } as const
  const note = { id: 'a', number: 1, mark, time: 2, text: 'Transition' }
  const split = { ...note, id: 'b', text: 'Color' }
  saveVideoTabNotes({ fileId: 'old', tabId: 'old' }, [note])
  saveVideoTabNotes({ fileId: 'old', tabId: 'split' }, [split])
  rekeyVideoTabNotes([{ oldFileId: 'old', newFileId: 'new' }])
  forgetVideoNotes('old', 'split')
  expect(readVideoTabNotes({ fileId: 'old', tabId: 'old' })).toEqual([])
  expect(readVideoTabNotes({ fileId: 'new', tabId: 'new' })).toEqual([note])
  forgetVideoNotes('new', 'new')
  expect(readVideoTabNotes({ fileId: 'new', tabId: 'new' })).toEqual([])
  expect(readVideoTabNotes({ fileId: 'new', tabId: 'split' })).toEqual([split])
  forgetVideoNotes('new')
  expect(readVideoTabNotes({ fileId: 'new', tabId: 'split' })).toEqual([])
})

it('keeps failed sends retryable and clears only the delivered snapshot across a rename', async () => {
  const owner = { fileId: 'clip', tabId: 'clip' }
  const renamed = { fileId: 'renamed', tabId: 'renamed' }
  const notes = [
    { id: 'pin', number: 1, time: 2, text: 'Trim here', mark: { kind: 'pin', x: 0.25, y: 0.5 } }
  ] as const
  saveVideoTabNotes(owner, notes)
  const attempt = prepareVideoTabSend(owner, notes, () => {})
  attempt.onPromptHandedOff(Promise.resolve({ delivered: false }))
  const retry = prepareVideoTabSend(owner, notes, () => {})
  expect(retry.canSendPrompt()).toBe(false)
  await Promise.resolve()
  expect(readVideoTabNotes(owner)).toBe(notes)
  expect(retry.canSendPrompt()).toBe(true)
  retry.onPromptHandedOff(Promise.resolve({ delivered: true }))
  rekeyVideoTabNotes([{ oldFileId: 'clip', newFileId: 'renamed' }])
  await Promise.resolve()
  expect(readVideoTabNotes(renamed)).toEqual([])
  const newer = [{ ...notes[0], text: 'New edit' }]
  saveVideoTabNotes(renamed, newer)
  retry.onPromptDelivered()
  expect(readVideoTabNotes(renamed)).toBe(newer)
  forgetVideoNotes('renamed')
})

it('retains notes when a terminal write succeeds without confirmation of agent readiness', async () => {
  const owner = { fileId: 'unconfirmed', tabId: 'unconfirmed' }
  const notes = [
    { id: 'a', number: 1, time: 2, text: 'Cut', mark: { kind: 'pin', x: 0, y: 0 } }
  ] as const
  saveVideoTabNotes(owner, notes)
  const send = prepareVideoTabSend(owner, notes, () => {})
  send.onPromptHandedOff(Promise.resolve({ delivered: true }))
  send.onUnconfirmed()
  send.onPromptDelivered()
  await Promise.resolve()
  expect(readVideoTabNotes(owner)).toBe(notes)
  expect(prepareVideoTabSend(owner, notes, () => {}).canSendPrompt()).toBe(true)
  forgetVideoNotes(owner.fileId)
})
