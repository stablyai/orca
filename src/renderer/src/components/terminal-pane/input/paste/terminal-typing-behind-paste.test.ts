import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pasteTerminalClipboard } from '../../clipboard/terminal-clipboard-paste'
import { sendTypingBehindPaste, writePasteAheadOfHeldTyping } from './terminal-typing-behind-paste'

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'Macintosh', platform: 'MacIntel' }))
afterEach(() => vi.unstubAllGlobals())

function slowClipboardTerminal() {
  const terminal = {}
  const pty: string[] = []
  const type = (data: string): void =>
    sendTypingBehindPaste(terminal, data, () => void pty.push(data))
  let shell = 'pty-1'
  const replaceShell = (): void => {
    shell = 'pty-2'
  }
  const paste = (accepted = true) => {
    let deliver!: (text: string) => void
    const read = new Promise<string>((resolve) => {
      deliver = resolve
    })
    const done = pasteTerminalClipboard({
      terminal,
      getPtyId: () => shell,
      readClipboardContent: async () => ({
        text: await read,
        filePaths: [],
        linkHtml: '',
        hasImage: null
      }),
      saveClipboardImageAsTempFile: async () => null,
      pasteText: (text) => {
        if (!accepted) {
          return false
        }
        // xterm reports a paste through the same data event as typing.
        writePasteAheadOfHeldTyping(terminal, () => type(text))
        return true
      }
    })
    return { deliver, done }
  }
  return { pty, type, paste, replaceShell }
}

it('writes slow pastes and later typing in the order they were entered', async () => {
  const { pty, type, paste } = slowClipboardTerminal()
  type('a')
  const first = paste()
  type('b')
  type('\x1b[<0;1;1M')
  type('\x1b[<35;2;1M')
  const second = paste()
  type('\r')
  second.deliver('SECOND')
  await new Promise((resolve) => setTimeout(resolve))
  expect(pty).toEqual(['a'])
  first.deliver('FIRST')
  await Promise.all([first.done, second.done])
  type('c')
  expect(pty).toEqual(['a', 'FIRST', 'b', '\x1b[<0;1;1M', 'SECOND', '\r', 'c'])
})

it('lets Ctrl+C through at once and drops the paste it abandoned', async () => {
  const { pty, type, paste } = slowClipboardTerminal()
  const abandoned = paste()
  type('b')
  type('\x03')
  type('c')
  abandoned.deliver('LATE')
  await abandoned.done
  expect(pty).toEqual(['\x03', 'c'])
})

it('never submits typing whose paste was refused', async () => {
  const { pty, type, paste } = slowClipboardTerminal()
  const refused = paste(false)
  type('\r')
  const next = paste()
  type('n')
  refused.deliver('REFUSED')
  next.deliver('NEXT')
  await Promise.all([refused.done, next.done])
  expect(pty).toEqual(['NEXT', 'n'])
})

it("keeps a replaced shell's paste away from the new shell and its typing", async () => {
  const { pty, type, paste, replaceShell } = slowClipboardTerminal()
  const stale = paste()
  replaceShell()
  type('n')
  expect(pty).toEqual(['n'])
  stale.deliver('STALE')
  await stale.done
  expect(pty).toEqual(['n'])
})
