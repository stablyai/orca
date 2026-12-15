import { describe, expect, it } from 'vitest'
import { encodeSetClipboard } from './scrcpy-control-protocol'
import { ScrcpyDeviceClipboard } from './scrcpy-device-clipboard'

// Device message: type 0, u32 text length, text.
function clipboardMessage(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  const header = Buffer.alloc(5)
  header.writeUInt32BE(payload.length, 1)
  return Buffer.concat([header, payload])
}

// ACK_CLIPBOARD for sequence 7, then a UHID_OUTPUT LED report for device 1.
const ACK = Buffer.from('010000000000000007', 'hex')
const UHID_OUTPUT = Buffer.from('02000100020102', 'hex')

describe('ScrcpyDeviceClipboard', () => {
  it('reads copied text from messages split at any byte, between other message types', () => {
    const stream = Buffer.concat([ACK, clipboardMessage('привет 👋'), UHID_OUTPUT, ACK])
    for (let cut = 1; cut < stream.length; cut += 1) {
      const clipboard = new ScrcpyDeviceClipboard()
      const texts = [
        ...clipboard.read(stream.subarray(0, cut), 0),
        ...clipboard.read(stream.subarray(cut), 0)
      ]
      expect(texts, `cut at ${cut}`).toEqual(['привет 👋'])
    }
  })

  it("drops the server's report of text Orca wrote, and a repeated report of one copy", () => {
    const clipboard = new ScrcpyDeviceClipboard()
    clipboard.noteControlMessage(encodeSetClipboard('typed', true), 1000)
    const echoes = Buffer.concat([clipboardMessage('typed'), clipboardMessage('typed')])
    expect(clipboard.read(echoes, 1060)).toEqual([])
    const copies = Buffer.concat([clipboardMessage('copied'), clipboardMessage('copied')])
    expect(clipboard.read(copies, 1100)).toEqual(['copied'])
    // Once the echo window has passed, the same text is a copy the person made.
    expect(clipboard.read(clipboardMessage('typed'), 3001)).toEqual(['typed'])
  })

  it('stops reading after a message it cannot frame', () => {
    const clipboard = new ScrcpyDeviceClipboard()
    expect(clipboard.read(Buffer.from([9, 0, 0, 0, 1, 65]), 0)).toEqual([])
    expect(clipboard.read(clipboardMessage('late'), 0)).toEqual([])
  })
})
