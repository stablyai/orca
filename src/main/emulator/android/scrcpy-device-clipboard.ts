import { RelayFrameBuffer } from '../../../shared/remote-runtime/relay/relay-frame-buffer'
import { decodeSetClipboardText } from './scrcpy-control-protocol'

// scrcpy server device messages v2.4 (DeviceMessageWriter.java): a type byte, then a body.
const DEVICE_MSG_TYPE = { CLIPBOARD: 0, ACK_CLIPBOARD: 1, UHID_OUTPUT: 2 } as const
const ACK_CLIPBOARD_BYTES = 9
const LENGTH_HEADER_BYTES = 5
// The server's whole message buffer; a longer body means the stream is out of step.
const MAX_MESSAGE_BYTES = 1 << 18

// On Android 15 the server reports Orca's own clipboard writes back within about 60 ms, and one
// copy up to twice. The window is long enough for a slow device and too short to copy the same text by hand.
export const SCRCPY_CLIPBOARD_ECHO_WINDOW_MS = 2000

function nextMessageBytes(buffer: RelayFrameBuffer): number | null {
  const type = buffer.peek(1)[0]
  if (type === DEVICE_MSG_TYPE.ACK_CLIPBOARD) {
    return ACK_CLIPBOARD_BYTES
  }
  if (type !== DEVICE_MSG_TYPE.CLIPBOARD && type !== DEVICE_MSG_TYPE.UHID_OUTPUT) {
    throw new Error(`unknown scrcpy device message type ${type}`)
  }
  if (buffer.length < LENGTH_HEADER_BYTES) {
    return null
  }
  const header = buffer.peek(LENGTH_HEADER_BYTES)
  // Clipboard: u32 text length. UHID output: u16 device id, u16 report length.
  const body = type === DEVICE_MSG_TYPE.CLIPBOARD ? header.readUInt32BE(1) : header.readUInt16BE(3)
  if (LENGTH_HEADER_BYTES + body > MAX_MESSAGE_BYTES) {
    throw new Error(`scrcpy device message of ${body} bytes exceeds the server limit`)
  }
  return LENGTH_HEADER_BYTES + body
}

/** Takes whole messages off `buffer` and returns their clipboard texts; a partial message stays queued. */
export function takeScrcpyClipboardTexts(buffer: RelayFrameBuffer): string[] {
  const texts: string[] = []
  while (buffer.length > 0) {
    const bytes = nextMessageBytes(buffer)
    if (bytes === null || buffer.length < bytes) {
      break
    }
    const message = buffer.take(bytes)
    if (message[0] === DEVICE_MSG_TYPE.CLIPBOARD) {
      texts.push(message.toString('utf8', LENGTH_HEADER_BYTES))
    }
  }
  return texts
}

export type ScrcpyClipboardDelivery = (text: string) => false | Promise<boolean>

/** Turns one session's control-socket bytes into the texts a person copied on the device. */
export class ScrcpyDeviceClipboard {
  private readonly pending = new RelayFrameBuffer()
  private recent: { text: string; until: number }[] = []
  private desynced = false

  /** Sees each outgoing control message: text Orca puts on the device clipboard comes back as a report, not a copy. */
  noteControlMessage(message: Buffer, now = Date.now()): void {
    const text = decodeSetClipboardText(message)
    if (text !== null) {
      this.remember(text, now)
    }
  }

  /**
   * Offers each text copied in `chunk` to `deliver`, which answers false when the host does not
   * want it, or else whether the write worked. A stream it cannot frame ends reading for the
   * session; input still works.
   */
  read(chunk: Buffer, deliver: ScrcpyClipboardDelivery, now = Date.now()): void {
    if (this.desynced) {
      return
    }
    // The socket may reuse its chunk memory while a partial message waits here.
    this.pending.append(Buffer.from(chunk))
    let texts: string[]
    try {
      texts = takeScrcpyClipboardTexts(this.pending)
    } catch (error) {
      this.desynced = true
      this.pending.clear()
      // The message names a type or a size, never clipboard text.
      console.warn('[emulator] stopped reading scrcpy device messages:', error)
      return
    }
    for (const text of texts) {
      if (!text || this.recent.some((entry) => entry.text === text && entry.until > now)) {
        continue
      }
      // Text the host turned down or failed to write stays new, so a later copy of it is delivered.
      const written = deliver(text)
      if (written === false) {
        continue
      }
      // Remembered before the write settles: the server's second report of one copy comes within ms.
      const marker = this.remember(text, now)
      void written.then((ok) => {
        if (!ok) {
          // Only this copy's marker: Orca may have written the same text to the device since.
          this.recent = this.recent.filter((entry) => entry !== marker)
        }
      })
    }
  }

  private remember(text: string, now: number): { text: string; until: number } {
    const marker = { text, until: now + SCRCPY_CLIPBOARD_ECHO_WINDOW_MS }
    this.recent = this.recent.filter((entry) => entry.until > now && entry.text !== text)
    this.recent.push(marker)
    return marker
  }
}
