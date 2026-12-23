import { expect, it } from 'vitest'
import { nativeChatNotesText, type NativeChatMediaNote } from './native-chat-media-notes'

it('keeps locations in an image-only text copy without changing the marked-image handoff', () => {
  const notes: NativeChatMediaNote[] = [
    { id: 'pin', number: 1, text: 'Align here', mark: { kind: 'pin', x: 0.125, y: 0.2 } },
    {
      id: 'box',
      number: 2,
      text: ' Keep this\r\narea\n2. as labeled ',
      mark: { kind: 'box', x: 0.3, y: 0.4, width: 0.25, height: 0.15 }
    }
  ]
  expect(nativeChatNotesText('chart.png', notes, null)).toBe(
    'Notes on chart.png (positions from top left):\n' +
      '1. [pin x=12.5%, y=20%] Align here\n' +
      '2. [box x=30%, y=40%, width=25%, height=15%] Keep this area 2. as labeled'
  )
  expect(nativeChatNotesText('chart.png', notes)).toBe(
    'Notes on chart.png (numbered marks in the attached image):\n' +
      '1. Align here\n2. Keep this area 2. as labeled'
  )
})
