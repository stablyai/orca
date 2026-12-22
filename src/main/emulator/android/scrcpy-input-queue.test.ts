import { describe, expect, it } from 'vitest'
import { sendScrcpyText } from './scrcpy-input-queue'
import type { ScrcpyControlTarget } from './scrcpy-stream-session'

describe('sendScrcpyText', () => {
  it('preserves literal tabs in a single-line Android paste', async () => {
    const messages: Buffer[] = []
    const control: ScrcpyControlTarget = {
      videoSize: () => null,
      sendControl: (message) => {
        messages.push(message)
        return true
      }
    }

    await expect(sendScrcpyText(control, 'Alice\t42', { paste: true })).resolves.toBe(true)

    expect(messages).toHaveLength(1)
    expect(messages[0].readUInt8(0)).toBe(9)
    expect(messages[0].readUInt8(9)).toBe(1)
    expect(messages[0].toString('utf8', 14)).toBe('Alice\t42')
  })
})
