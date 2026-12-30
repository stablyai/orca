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
  catchUp: () => Promise<void> = async () => {},
  shellsReadingChanged: (ptyId: string) => void = () => {}
) {
  return new RestoredAgentDialogs(
    {
      getPty,
      prefersProvider: () => false,
      readWaitScreen: async () => null,
      shellsReadingChanged
    },
    { read: () => null },
    {
      currentProviderFrame: () => null,
      captureProviderFrame: async () => null,
      lateProviderFrame: () => undefined
    },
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

it('stands a restored hold on a monitor Claude counts in its footer', () => {
  for (const footer of [
    '  \u23F5\u23F5 bypass permissions on \u00B7 1 monitor',
    '  \u00B7 1 shell, 1 monitor'
  ]) {
    expect(dialogsShowing({ lines: [...composer, footer] }).readBackgroundShells('pty-1')).toEqual({
      listedAt: now
    })
  }
})

// As Claude Code 2.1.358 paints its transcript, task window and /model picker over the footer.
it.each([
  [
    'the transcript',
    ['\u25CF Running the tests', '  Showing detailed transcript \u00B7 ctrl+o to toggle']
  ],
  [
    'the task window',
    [
      '  Background tasks',
      '  \u276F 1. sleep 600 (running)',
      '  \u2191/\u2193 to select \u00B7 Enter to view \u00B7 Esc to close'
    ]
  ],
  [
    'the /model picker',
    ['  Select model', '  \u276F 1. Default (recommended)', '  Enter to confirm \u00B7 Esc to exit']
  ]
])(
  'keeps a restored hold while %s covers the footer, and lists it again once closed',
  (_shown, menu) => {
    const screen: Screen = { lines: menu }
    const dialogs = dialogsShowing(screen)
    expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
    vi.setSystemTime(now + 5_000)
    screen.lines = [...composer, footerWithShells]
    expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now + 5_000 })
    // Opened again later: the hold keeps the time the shells were last listed.
    vi.setSystemTime(now + 60_000)
    screen.lines = menu
    expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now + 5_000 })
  }
)

it('asks for a screen at most once a minute when the requests bring none', async () => {
  const catchUp = vi.fn(async () => {})
  const dialogs = dialogsShowing({ lines: null }, undefined, catchUp)
  for (let second = 0; second < 5; second++) {
    vi.setSystemTime(now + second * 1_000)
    expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(catchUp).toHaveBeenCalledTimes(1)
  vi.setSystemTime(now + 60_000)
  dialogs.readBackgroundShells('pty-1')
  expect(catchUp).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(0)
  // A replaced process may ask at once.
  dialogs.forget('pty-1')
  dialogs.readBackgroundShells('pty-1')
  expect(catchUp).toHaveBeenCalledTimes(3)
})

it('tells the publisher when a requested screen lands and changes the hold, unasked', async () => {
  const screen: Screen = { lines: null }
  const changed = vi.fn()
  const dialogs = dialogsShowing(
    screen,
    undefined,
    async () => {
      screen.lines = [...composer, footerWithShells]
    },
    changed
  )
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(changed).toHaveBeenCalledExactlyOnceWith('pty-1')
})

it('judges a provider frame that lands after its capture gave up waiting', async () => {
  let frame: { lines: readonly string[] } | null = null
  let land!: () => void
  const late = new Promise<null>((resolve) => {
    land = () => {
      frame = { lines: [...composer, '  \u23F5\u23F5 bypass permissions on'] }
      resolve(null)
    }
  })
  const changed = vi.fn()
  const dialogs = new RestoredAgentDialogs(
    {
      getPty: () => undefined,
      prefersProvider: () => true,
      readWaitScreen: async () => null,
      shellsReadingChanged: changed
    },
    { read: () => null },
    {
      currentProviderFrame: () => null,
      captureProviderFrame: async () => null,
      lateProviderFrame: () => late
    },
    { read: () => frame, catchUp: async () => {} }
  )
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(changed).not.toHaveBeenCalled()
  land()
  await vi.advanceTimersByTimeAsync(0)
  expect(changed).toHaveBeenCalledExactlyOnceWith('pty-1')
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
})

// As Claude Code 2.1.358 paints them: `?` replaces the footer with its shortcuts, and a 36-column pane cuts the count.
const shortcutsHelp = [
  '  ! for shell mode        esc twice to clear input           ctrl+shift+_ to undo',
  '  / for commands          shift+tab to cycle modes           ctrl+z to suspend',
  '  @ for file paths        ctrl+x =/- to change effort        ctrl+v to paste images'
]
const narrowComposer = ['\u2500'.repeat(36), '\u276F', '\u2500'.repeat(36)]

it.each([
  ['the `?` shortcut list', [...composer, ...shortcutsHelp]],
  [
    'a pane too narrow for the count',
    [...narrowComposer, '  \u23F5\u23F5 bypass permissions on \u00B7 1 she']
  ],
  [
    'a pane that cuts the count off whole',
    [...narrowComposer, '  \u23F5\u23F5 bypass permissions on \u00B7']
  ]
])('keeps a restored hold while %s hides the count', (_shown, hidden) => {
  const screen: Screen = { lines: hidden }
  const dialogs = dialogsShowing(screen)
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: null })
  screen.lines = [...composer, footerWithShells]
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  vi.setSystemTime(now + 60_000)
  screen.lines = hidden
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
})

it('still ends a hold on a narrow footer whose last row is not a cut count', () => {
  const dialogs = dialogsShowing({
    lines: [...narrowComposer, '  \u23F5\u23F5 bypass permissions on']
  })
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
})

it('does not trust a footer a killed Claude left above an indented shell prompt', () => {
  const screen = { lines: [...composer, footerWithShells, '  user@host repo $ '] }
  expect(dialogsShowing(screen).readBackgroundShells('pty-1')).toBe('gone')
})

it('keeps the listing time while a busy title seen live outranks the hold', () => {
  const pty: NonNullable<ReturnType<RestoredAgentDialogsHost['getPty']>> = {
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true
  }
  const screen: Screen = { lines: [...composer, footerWithShells] }
  const dialogs = dialogsShowing(screen, () => pty)
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  pty.lastAgentStatus = 'working'
  expect(dialogs.readBackgroundShells('pty-1')).toBe('gone')
  // Idle again with the screen covered: the hold still dates from its listing.
  pty.lastAgentStatus = 'idle'
  screen.lines = [...composer, ...shortcutsHelp]
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
})

it('tells the publisher when a landed screen lists a hold whose listing had expired', async () => {
  const screen: Screen = { lines: [...composer, footerWithShells] }
  const changed = vi.fn()
  const dialogs = dialogsShowing(
    screen,
    undefined,
    async () => {
      screen.lines = [...composer, footerWithShells]
    },
    changed
  )
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  // No screen for 31 minutes: the listing is too old to stand.
  screen.lines = null
  vi.setSystemTime(now + 31 * 60_000)
  expect(dialogs.readBackgroundShells('pty-1')).toEqual({ listedAt: now })
  await vi.advanceTimersByTimeAsync(0)
  expect(changed).toHaveBeenCalledExactlyOnceWith('pty-1')
})
