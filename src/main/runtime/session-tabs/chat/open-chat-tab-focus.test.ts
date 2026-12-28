// A chat focus shares one queue with terminal focuses, so the newest request alone moves the window.
import { expect, it, vi } from 'vitest'
import { TerminalFocus, type TerminalFocusHost } from '../../terminal/focus/terminal-focus'
import { TerminalFocusNavigationCoalescer } from '../../terminal/focus/terminal-focus-navigation-coalescer'
import { focusOpenChatTab } from './open-chat-tab-focus'

it.each([
  // [tab is open, a window took it, focused]
  [true, true, true],
  [true, false, false],
  [false, true, false]
] as const)('open %s and taken %s reports focused %s', async (open, taken, focused) => {
  const shown: string[] = []
  await expect(
    focusOpenChatTab(new TerminalFocusNavigationCoalescer(), {
      sessionId: 'chat-a',
      isOpen: () => open,
      show: () => {
        shown.push('chat-a')
        return taken
      }
    })
  ).resolves.toBe(focused)
  expect(shown).toEqual(open ? ['chat-a'] : [])
})

it('a chat focus waiting behind a terminal reveal loses to a newer chat focus', async () => {
  let revealStarted = false
  let answerReveal = (_answer: { tabId: string; title: string }): void => {}
  const reveal = new Promise<{ tabId: string; title: string }>((resolve) => {
    answerReveal = resolve
  })
  const notifier = {
    revealTerminalSession: () => {
      revealStarted = true
      return reveal
    }
  }
  const terminalFocus = new TerminalFocus(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a PTY-backed focus reaches only these members.
    {
      getLivePtyForHandle: () => ({
        pty: { connected: true, worktreeId: 'repo::/scan', ptyId: 'pty-scan' },
        record: { tabId: 'tab' }
      }),
      paneOfPty: () => ({ tabId: 'tab', paneKey: null }),
      tabWorkspaceOf: () => 'repo::/scan',
      titleOf: () => 'scan',
      getNotifier: () => notifier
    } as unknown as TerminalFocusHost
  )
  const shown: string[] = []
  const focusChat = (sessionId: string): Promise<boolean> =>
    focusOpenChatTab(terminalFocus.navigations, {
      sessionId,
      isOpen: () => true,
      show: () => {
        shown.push(sessionId)
        return true
      }
    })

  const terminal = terminalFocus.focus('term_scan')
  await vi.waitFor(() => expect(revealStarted).toBe(true))
  const older = focusChat('chat-a')
  const newer = focusChat('chat-b')
  answerReveal({ tabId: 'tab', title: 'scan' })
  await expect(older).resolves.toBe(false)
  await expect(newer).resolves.toBe(true)
  await expect(terminal).resolves.toMatchObject({ navigated: false })
  expect(shown).toEqual(['chat-b'])
})
