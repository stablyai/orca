import { expect, it, vi } from 'vitest'
import { pasteTerminalClipboard } from '../../clipboard/terminal-clipboard-paste'
import {
  beginSlowSourcePaste,
  holdInputBehindPaste,
  noteClipboardSource
} from './terminal-slow-source-paste'

vi.stubGlobal('document', { activeElement: null })

const EMPTY = { text: '', filePaths: [], linkHtml: '', hasImage: null }

function slowTerminal() {
  noteClipboardSource({ ...EMPTY, sourceIsSlow: true })
  const pty: string[] = []
  const type = (data: string): void => {
    const send = (): void => void pty.push(data)
    if (!holdInputBehindPaste(terminal, data, send)) {
      send()
    }
  }
  const terminal = { modes: { bracketedPasteMode: false }, options: {}, input: type }
  let shell = 'pty-1'
  const replaceShell = (): void => {
    shell = 'pty-2'
  }
  const paste = () => {
    let deliver!: (text: string) => void
    const read = new Promise<string>((resolve) => {
      deliver = resolve
    })
    const pane = { terminal, container: { contains: () => true } }
    // @ts-expect-error -- a paste touches only these members
    const slow = beginSlowSourcePaste(pane, () => shell)
    const done = pasteTerminalClipboard({
      readClipboardContent: () =>
        slow!.read(async () => ({ ...EMPTY, text: await read, sourceIsSlow: true }), false),
      saveClipboardImageAsTempFile: async () => null,
      pasteText: (text) => {
        slow!.write(text)
        return true
      }
    }).finally(slow!.end)
    return { deliver, done }
  }
  return { pty, type, paste, replaceShell }
}

it('writes slow pastes and later input in the order they were entered', async () => {
  const { pty, type, paste } = slowTerminal()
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

it.each([
  ['Ctrl+C', '\x03'],
  ['a replaced shell', 'n']
])('drops the pending paste on %s and sends that input at once', async (reason, input) => {
  const { pty, type, paste, replaceShell } = slowTerminal()
  const abandoned = paste()
  type('b')
  if (reason === 'a replaced shell') {
    replaceShell()
  }
  type(input)
  abandoned.deliver('LATE')
  await abandoned.done
  expect(pty).toEqual([input])
})
