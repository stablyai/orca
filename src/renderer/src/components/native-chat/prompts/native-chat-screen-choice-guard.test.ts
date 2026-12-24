// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { parseTerminalChoicePrompt } from '../../../../../shared/native-chat/input/native-chat-terminal-choice-prompt'
import { nativeChatTerminalScreen } from '../../terminal-pane/chat/native-chat-terminal-screen'
import { useScreenChoiceGuardedSend } from './use-native-chat-interactive-prompt-card'

const GAP = '\x1b[1C'
const RULE = '╌'.repeat(80)
const menu = (options: readonly string[]): string =>
  `\x1b[2J\x1b[H${RULE}\r\n${GAP}helm${GAP}upgrade\r\n${RULE}\r\n\r\n${GAP}Do${GAP}you${GAP}want${GAP}to${GAP}proceed?\r\n${options
    .map((label, index) => `\x1b[2C${index + 1}.${GAP}${label}\r\n`)
    .join('')}\r\n\x1b[2mEsc to cancel`

it('sends a screen-read choice only while the terminal still shows the same menu', async () => {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve))
  const screen = nativeChatTerminalScreen(terminal)
  await write(menu(['Yes', 'No']))
  const approval = parseTerminalChoicePrompt(screen.read())
  if (!approval) {
    throw new Error('the menu was not read')
  }
  expect(approval.options).toEqual([
    { label: 'Yes', send: '1' },
    { label: 'No', send: '2' }
  ])

  const sendRawVerified = vi.fn(async () => true)
  const send = {
    sendAnswer: () => ({ settleAfterMs: 0 }),
    sendRaw: () => {},
    sendRawVerified,
    cancelPending: () => {},
    cancelAsk: async () => false,
    cancel: () => {}
  }
  const { result } = renderHook(() =>
    useScreenChoiceGuardedSend(send, { kind: 'approval', approval }, screen)
  )
  expect(await result.current.sendRawVerified('2')).toBe(true)

  await write(menu(['No', 'Yes']))
  expect(await result.current.sendRawVerified('2')).toBe(false)
  await write('\x1b[2J\x1b[H$ ')
  expect(await result.current.sendRawVerified('2')).toBe(false)
  expect(sendRawVerified).toHaveBeenCalledTimes(1)
  terminal.dispose()
})
