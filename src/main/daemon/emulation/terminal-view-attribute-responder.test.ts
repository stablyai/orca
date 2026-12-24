/** Hidden terminals answer DECRQM 2031 themselves; xterm reports the mode as unrecognized. */
import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from './headless-emulator'

describe('installTerminalViewAttributeResponder mode 2031', () => {
  it('reports reset until the program subscribes and still lets xterm answer other modes', async () => {
    const replies: string[] = []
    const emulator = new HeadlessEmulator({
      cols: 80,
      rows: 24,
      onQueryReply: (reply) => replies.push(reply)
    })
    emulator.installViewAttributeResponder(() => null)

    await emulator.write('\x1b[?2031$p')
    expect(replies).toEqual([])

    await emulator.write('\x1b[?2031$p', { forwardQueryReplies: true })
    await emulator.write('\x1b[?2031;2004h\x1b[?2004$p\x1b[?2031$p', { forwardQueryReplies: true })
    await emulator.write('\x1b[?2031l\x1b[?2031$p', { forwardQueryReplies: true })

    expect(replies).toEqual([
      '\x1b[?2031;2$y',
      '\x1b[?2004;1$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y'
    ])
  })
})
