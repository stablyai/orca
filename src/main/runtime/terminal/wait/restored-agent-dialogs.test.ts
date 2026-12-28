import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RestoredAgentDialogs, type RestoredAgentDialogsHost } from './restored-agent-dialogs'
import type { TrustedTerminalScreen } from '../output/trusted-terminal-screens'

const now = 1_800_000_000_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

type Screen = { lines: readonly string[] | null; tailRows?: TrustedTerminalScreen['tailRows'] }

function dialogsShowing(
  screen: Screen,
  getPty: RestoredAgentDialogsHost['getPty'] = () => undefined,
  catchUp: () => Promise<void> = async () => {}
) {
  return new RestoredAgentDialogs(
    { getPty, prefersProvider: () => false, readWaitScreen: async () => null },
    { read: () => null },
    { currentProviderFrame: () => null, captureProviderFrame: async () => null },
    {
      read: () => (screen.lines ? { lines: screen.lines, tailRows: screen.tailRows } : null),
      catchUp
    }
  )
}

const turnEndLine = '\u273B Baked for 4m 2s \u00B7 done 1:31 AM \u00B7 1 shell still running'
const composer = ['\u2500'.repeat(60), '\u276F ', '\u2500'.repeat(60)]
const footerWithShells =
  '  \u23F5\u23F5 bypass permissions on \u00B7 2 shells \u00B7 \u2190 1 agent'

it('stands a restored shell hold on the count in the footer and on nothing else on the screen', () => {
  const screen: { lines: readonly string[] | null } = { lines: null }
  const dialogs = dialogsShowing(screen)
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  screen.lines = ['', '  ']
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  screen.lines = [turnEndLine, ...composer, footerWithShells]
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  // The shells ended; the turn-end line above still names one.
  screen.lines = [turnEndLine, ...composer, '  \u23F5\u23F5 bypass permissions on']
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
  // A later turn's shells do not bring the restored row back.
  screen.lines = [...composer, footerWithShells]
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
})

it('keeps the time the shells were listed when output outdates the screen before the next read', async () => {
  const screen: Screen = { lines: null }
  const dialogs = dialogsShowing(screen, undefined, async () => {
    screen.lines = [...composer, footerWithShells]
  })
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  await vi.advanceTimersByTimeAsync(0)
  screen.lines = null
  vi.setSystemTime(now + 30_000)
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  // A replaced process owes nothing to the old screen.
  dialogs.forget('pty-1')
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
})

it('does not trust the footer a killed Claude left above the shell prompt', () => {
  const screen = { lines: [turnEndLine, ...composer, footerWithShells, 'user@host repo $ '] }
  expect(dialogsShowing(screen).readBackgroundShells('pty-1')).toBe('gone')
})

it('lets a busy title seen live outrank a restored shell hold, without ending it for good', () => {
  const pty: NonNullable<ReturnType<RestoredAgentDialogsHost['getPty']>> = {
    lastAgentStatus: 'working',
    lastAgentStatusObservedLive: true
  }
  const dialogs = dialogsShowing({ lines: [...composer, footerWithShells] }, () => pty)
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
  pty.lastAgentStatus = 'permission'
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
  pty.lastAgentStatus = 'idle'
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  // A status seeded on reattach was not seen live, so it is no newer than the row.
  pty.lastAgentStatus = 'working'
  pty.lastAgentStatusObservedLive = false
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
})

it('reads a shell count a narrow pane wrapped across rows', () => {
  const lines = [
    ...composer,
    '  \u23F5\u23F5 bypass permissions on \u00B7 2 s',
    'hells \u00B7 \u2193 to manage'
  ]
  const tailRows = lines.map((_, index) => ({ wrapped: index === 4, trailingSpaces: 0 }))
  expect(dialogsShowing({ lines, tailRows }).readBackgroundShells('pty-1')).toEqual({
    listedAt: now
  })
})
