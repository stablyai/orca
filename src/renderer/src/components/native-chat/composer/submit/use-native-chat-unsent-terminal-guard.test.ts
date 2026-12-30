// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalInputRead } from '#shared/agent-session/view/unsent-terminal-input'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { useNativeChatSessionOptionCommand } from '../../session/options/terminal/use-native-chat-session-option-command'
import { useNativeChatUnsentTerminalGuard } from './use-native-chat-unsent-terminal-guard'

let paneKey = ''
let panes = 0
let input: TerminalInputRead
beforeEach(() => {
  paneKey = `tab-${++panes}:leaf`
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method }: { method: string }) => ({
        ok: true,
        result: { terminal: method === 'terminal.read' ? input : { handle: 'term' } }
      })
    }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function renderGuard(
  shown: () => string | null,
  heldDraft?: { text: string; fromTerminal?: boolean }
) {
  const sent: string[] = []
  const notices: (string | null)[] = []
  const confirm = vi.fn(async () => true)
  const { result } = renderHook(
    () =>
      useNativeChatUnsentTerminalGuard({
        send: (_, admitUnsent) => {
          const unshown = admitUnsent()
          if (unshown !== null) {
            sent.push(unshown)
          }
          return unshown !== null
        },
        paneKey,
        ptyId: 'pty',
        draft: 'message',
        heldDraft,
        readTerminalDraft: shown,
        setNotice: (notice) => notices.push(notice)
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(ConfirmationDialogContext.Provider, { value: confirm }, children)
    }
  )
  const submit = () =>
    act(async () => {
      result.current()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  return { submit, confirm, sent, notices }
}

it.each(['[Image #1]', '[Image #2]'])(
  'asks again, then sends, when a picture was replaced by %s',
  async (next) => {
    let line = '[Image #1]'
    input = { composer: { line, typed: 1 } }
    const { submit, confirm, sent } = renderGuard(() => line)
    confirm.mockImplementationOnce(async () => {
      line = next
      input = { composer: { line, typed: 3 } }
      return true
    })
    await submit()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(sent).toEqual([''])
  }
)

it('sends nothing over an input line its host cannot show', async () => {
  input = { source: 'screen-unavailable' }
  const { submit, confirm, sent, notices } = renderGuard(() => null)
  await submit()
  expect(confirm).not.toHaveBeenCalled()
  expect(sent).toEqual([])
  expect(notices).toEqual(['Message not sent'])
})

it.each([
  ['report', { text: 're' }],
  ['match a  b', { text: 'match a b', fromTerminal: true }],
  ['if ready:\n    dock()', { text: 'if ready:\n  dock()', fromTerminal: true }],
  ['one\ntwo', { text: 'one two', fromTerminal: true }]
])('saves %j whole when the chat holds something else', async (line, heldDraft) => {
  const { submit, sent } = renderGuard(() => line, heldDraft)
  await submit()
  expect(sent).toEqual([line])
  expect(readNativeChatDraftCache(paneKey)).toBe(line)
})

it.each([
  { shown: 'keep these words', host: null, isWritten: true, saved: 'keep these words' },
  { shown: 'look [Image #1]', host: null, isWritten: false, saved: '' },
  { shown: null, host: null, isWritten: false, saved: '' }
])(
  'an option command clears no unsaved line ($shown)',
  async ({ shown, host, isWritten, saved }) => {
    input = { composer: { line: host, typed: 1 } }
    const written: string[] = []
    vi.stubGlobal('api', {
      pty: {
        writeAccepted: async (_: string, data: string) => written.push(data) > 0,
        write: (_: string, data: string) => written.push(data)
      }
    })
    const { result, unmount } = renderHook(() =>
      useNativeChatSessionOptionCommand({
        agent: 'opencode',
        disabled: false,
        paneKey,
        resolveTarget: () => ({ ptyId: 'pty' }),
        readTerminalDraft: () => shown
      })
    )
    await act(async () => {
      await Promise.resolve(result.current.dispatch('/model sonnet')).catch(() => undefined)
    })
    expect(written.length > 0).toBe(isWritten)
    expect(readNativeChatDraftCache(paneKey) ?? '').toBe(saved)
    unmount()
  }
)
