import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { paneSessionStub } from '../test-fixtures/pane-session-stub'
import { writeHeadlessTerminal } from '../test-fixtures/pty-connection-test-async'
import { bindFreshSpawnFollowReset } from './fresh-spawn-follow-reset'

type CursorModeTerminal = Terminal & {
  _core?: {
    coreService?: {
      decPrivateModes?: { cursorStyle?: string; cursorBlink?: boolean }
    }
  }
}

it.each([
  {
    name: 'live unrecognized normal-buffer TUI',
    alt: false,
    agent: false,
    ended: false,
    owner: undefined,
    foreground: 'mitos',
    keepFocusAndMouse: true,
    keepCursorHidden: true,
    keepCursorStyle: true
  },
  {
    name: 'live unrecognized alt-screen TUI',
    alt: true,
    agent: false,
    ended: false,
    owner: undefined,
    foreground: 'helix',
    keepFocusAndMouse: true,
    keepCursorHidden: true,
    keepCursorStyle: true
  },
  {
    name: 'unprobed alt-screen TUI',
    alt: true,
    agent: false,
    ended: false,
    owner: undefined,
    foreground: undefined,
    keepFocusAndMouse: true,
    keepCursorHidden: true,
    keepCursorStyle: true
  },
  {
    name: 'known agent',
    alt: false,
    agent: true,
    ended: false,
    owner: undefined,
    foreground: 'claude',
    keepFocusAndMouse: true,
    keepCursorHidden: true,
    keepCursorStyle: true
  },
  {
    name: 'ordinary shell with a foreground proof',
    alt: false,
    agent: false,
    ended: false,
    owner: undefined,
    foreground: 'bash',
    keepFocusAndMouse: false,
    keepCursorHidden: false,
    keepCursorStyle: false
  },
  {
    name: 'unproven ordinary shell',
    alt: false,
    agent: false,
    ended: false,
    owner: undefined,
    foreground: undefined,
    keepFocusAndMouse: false,
    keepCursorHidden: false,
    keepCursorStyle: false
  },
  {
    name: 'dead TUI with a stale agent title',
    alt: true,
    agent: true,
    ended: false,
    owner: 'shell',
    foreground: 'bash',
    keepFocusAndMouse: false,
    keepCursorHidden: false,
    keepCursorStyle: false
  },
  {
    name: 'cold restore with a live-looking title',
    alt: true,
    agent: true,
    ended: true,
    owner: undefined,
    foreground: 'helix',
    keepFocusAndMouse: false,
    keepCursorHidden: false,
    keepCursorStyle: false
  }
])(
  'reattach reset preserves live TUI modes and clears dead shell modes: $name',
  async ({
    alt,
    agent,
    ended,
    owner,
    foreground,
    keepFocusAndMouse,
    keepCursorHidden,
    keepCursorStyle
  }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reset only reads the stubbed session members.
    const session = paneSessionStub({
      kittyKeyboardModes: { isAlternateScreen: alt },
      shouldPreserveAgentReattachModes: () => agent
    }) as unknown as ConnectPanePtySession
    bindFreshSpawnFollowReset(session)
    const payload = `${alt ? '\x1b[?1049h' : ''}\x1b[?1004h\x1b[?1002h\x1b[3 q\x1b[?25l`
    const reset = session.chooseReattachReplayReset(
      payload,
      ended,
      alt,
      owner,
      undefined,
      foreground
    )
    const term = new Terminal({ allowProposedApi: true })
    try {
      await writeHeadlessTerminal(term, `${payload}${reset}`)
      expect(term.modes.sendFocusMode).toBe(keepFocusAndMouse)
      expect(term.modes.mouseTrackingMode).toBe(keepFocusAndMouse ? 'drag' : 'none')
      expect(term.modes.showCursor).toBe(!keepCursorHidden)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads vendored xterm internal mode state, matching production.
      const decPrivate = (term as CursorModeTerminal)._core?.coreService?.decPrivateModes
      expect(decPrivate?.cursorStyle).toBe(keepCursorStyle ? 'underline' : undefined)
      if (owner === 'shell') {
        expect(term.buffer.active.type).toBe('normal')
      }
    } finally {
      term.dispose()
    }
  }
)
