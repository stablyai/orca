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
