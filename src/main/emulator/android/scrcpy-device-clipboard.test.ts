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

// The texts offered to the host, which by default takes and writes each one.
function delivered(
  clipboard: ScrcpyDeviceClipboard,
  chunk: Buffer,
  now: number,
  answer: false | Promise<boolean> = Promise.resolve(true)
): string[] {
  const texts: string[] = []
  clipboard.read(chunk, (text) => (texts.push(text), answer), now)
  return texts
}

describe('ScrcpyDeviceClipboard', () => {
  it('reads copied text from messages split at any byte, between other message types', () => {
    const stream = Buffer.concat([ACK, clipboardMessage('привет 👋'), UHID_OUTPUT, ACK])
    for (let cut = 1; cut < stream.length; cut += 1) {
      const clipboard = new ScrcpyDeviceClipboard()
      const texts = [
        ...delivered(clipboard, stream.subarray(0, cut), 0),
        ...delivered(clipboard, stream.subarray(cut), 0)
      ]
      expect(texts, `cut at ${cut}`).toEqual(['привет 👋'])
    }
  })

  it("drops the server's report of text Orca wrote, and a repeated report of one copy", () => {
    const clipboard = new ScrcpyDeviceClipboard()
    clipboard.noteControlMessage(encodeSetClipboard('typed', true), 1000)
    const echoes = Buffer.concat([clipboardMessage('typed'), clipboardMessage('typed')])
    expect(delivered(clipboard, echoes, 1060)).toEqual([])
    const copies = Buffer.concat([clipboardMessage('copied'), clipboardMessage('copied')])
    expect(delivered(clipboard, copies, 1100)).toEqual(['copied'])
    // Once the echo window has passed, the same text is a copy the person made.
    expect(delivered(clipboard, clipboardMessage('typed'), 3001)).toEqual(['typed'])
  })

  it('offers text again after the host turned it down or failed to write it', async () => {
    const clipboard = new ScrcpyDeviceClipboard()
    const copy = clipboardMessage('id-42')
    expect(delivered(clipboard, copy, 0, false)).toEqual(['id-42'])
    const failed = Promise.resolve(false)
    expect(delivered(clipboard, Buffer.concat([copy, copy]), 100, failed)).toEqual(['id-42'])
    await failed
    expect(delivered(clipboard, copy, 500)).toEqual(['id-42'])
  })

  it("keeps Orca's later write of the same text an echo when the earlier host write fails", async () => {
    const clipboard = new ScrcpyDeviceClipboard()
    const copy = clipboardMessage('id-42')
    const failed = Promise.resolve(false)
    delivered(clipboard, copy, 0, failed)
    clipboard.noteControlMessage(encodeSetClipboard('id-42', true), 100)
    await failed
    expect(delivered(clipboard, copy, 160)).toEqual([])
  })

  it('stops reading after a message it cannot frame', () => {
    const clipboard = new ScrcpyDeviceClipboard()
    expect(delivered(clipboard, Buffer.from([9, 0, 0, 0, 1, 65]), 0)).toEqual([])
    expect(delivered(clipboard, clipboardMessage('late'), 0)).toEqual([])
  })
})
