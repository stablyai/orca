import { describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import {
  INITIAL_MODE_2031_REPLY_SCAN_STATE,
  type TerminalColorSchemeMode
} from '../../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { maybePushMode2031Flip } from '../../emulation/terminal-mode-2031-replies'
import { installMode2031StatusQueryReplies } from '../../emulation/terminal-mode-2031-status-query'
import {
  bindHiddenPaneMode2031Facts,
  bindLivePaneMode2031Observation,
  bindPaneMode2031Reset
} from './pane-mode-2031-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ settings: { theme: 'system' } }) }
}))
vi.mock('@/lib/terminal/appearance/terminal-theme', () => ({
  getSystemPrefersDark: () => true
}))
vi.mock('@/lib/pane-manager/terminal-fit/mobile-fit-overrides', () => ({
  getFitOverrideForPty: () => null
}))

/** A visible pane on `ptyId` whose program subscribed, with the DECRQM handler its xterm got on mount. */
function subscribedPane(ptyId: string) {
  const sent: string[] = []
  const transport = {
    getPtyId: () => ptyId,
    isConnected: () => true,
    sendInputImmediate: (data: string) => {
      sent.push(data)
      return true
    }
  }
  const paneMode2031 = new Map<number, boolean>()
  const paneLastThemeMode = new Map<number, TerminalColorSchemeMode>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session is an open bag; these installers read only the fields set here.
  const session = {
    disposed: false,
    pane: { id: 1 },
    transport,
    deps: {
      paneMode2031Ref: { current: paneMode2031 },
      paneLastThemeModeRef: { current: paneLastThemeMode }
    },
    isHiddenDeliveryGateManagedPty: () => false,
    remoteOutputGatedPtyId: null,
    mode2031ReplyScanState: INITIAL_MODE_2031_REPLY_SCAN_STATE
  } as unknown as ConnectPanePtySession
  bindLivePaneMode2031Observation(session)
  bindPaneMode2031Reset(session)
  bindHiddenPaneMode2031Facts(session)

  let query: ((params: (number | number[])[]) => boolean | Promise<boolean>) | undefined
  const replies: string[] = []
  const mode2031 = installMode2031StatusQueryReplies({
    parser: {
      registerCsiHandler: (id, handler) => {
        if (id.intermediates === '$' && id.final === 'p') {
          query = handler
        }
        return { dispose: () => {} }
      },
      registerEscHandler: () => ({ dispose: () => {} })
    },
    sendInput: (data) => {
      replies.push(data)
    },
    isReplaying: () => false,
    // The xterm parsed the program's DECSET.
    subscribed: true
  })
  session.terminalCapabilityRepliesDisposable = {
    ...mode2031,
    replyPrimaryDeviceAttributesQuery: () => false
  }
  session.observeLiveMode2031Chunk('\x1b[?2031h')
  return {
    session,
    sent,
    /** What applyTerminalAppearance does for a mounted pane when the OS turns light. */
    flipToLight: () =>
      maybePushMode2031Flip(1, 'light', transport, paneMode2031, paneLastThemeMode),
    askDecrqm: () => {
      void query?.([2031])
      return replies.pop()
    }
  }
}

/** A visible pane whose real xterm answers DECRQM, with nothing parsed yet. */
function paneWithXterm() {
  const terminal = new Terminal({ allowProposedApi: true })
  const replies: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session is an open bag; these installers read only the fields set here.
  const session = {
    disposed: false,
    pane: { id: 1, terminal },
    transport: { getPtyId: () => 'pty-queued' },
    deps: {
      paneMode2031Ref: { current: new Map<number, boolean>() },
      paneLastThemeModeRef: { current: new Map<number, TerminalColorSchemeMode>() }
    },
    isHiddenDeliveryGateManagedPty: () => false,
    remoteOutputGatedPtyId: null,
    mode2031ReplyScanState: INITIAL_MODE_2031_REPLY_SCAN_STATE
  } as unknown as ConnectPanePtySession
  bindHiddenPaneMode2031Facts(session)
  session.terminalCapabilityRepliesDisposable = installMode2031StatusQueryReplies({
    parser: terminal.parser,
    sendInput: (data) => void replies.push(data),
    isReplaying: () => false,
    subscribed: false
  })
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  return { session, terminal, replies, write }
}

describe('a mode-2031 subscription main retired', () => {
  it('stays retired when the subscriber’s queued DECSET parses after the fact', async () => {
    const pane = paneWithXterm()
    // Main read these bytes before it retired the subscriber; this pane has not parsed them yet.
    pane.terminal.write('\x1b[?2031h')
    pane.session.handleMode2031RetiredFact()

    await pane.write('\x1b[?2031$p')
    // A program that subscribes after the retirement is answered set.
    await pane.write('\x1b[?2031h\x1b[?2031$p')
    expect(pane.replies).toEqual(['\x1b[?2031;2$y', '\x1b[?2031;1$y'])
  })

  it('does not let a DECSET deferred on an unfinished tail re-subscribe after the retirement', () => {
    const pane = subscribedPane('pty-deferred')
    // The program's last write repeats the DECSET; the shell's split prompt color defers its decision.
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h\x1b]133;D;137\x07\x1b[')
    pane.session.handleMode2031RetiredFact()
    pane.session.observeLiveMode2031Chunk('31m$ ')

    pane.flipToLight()
    expect(pane.sent).toEqual([])
  })
  it('sends no theme report to the shell left in front, and DECRQM answers reset', () => {
    const pane = subscribedPane('pty-killed')
    // The program was killed without ?2031l; main read the shell in front again.
    pane.session.handleMode2031RetiredFact()

    pane.flipToLight()
    expect(pane.sent).toEqual([])
    expect(pane.askDecrqm()).toBe('\x1b[?2031;2$y')
  })

  it('keeps reporting flips to a subscriber main never retired', () => {
    const pane = subscribedPane('pty-stays')

    pane.flipToLight()
    expect(pane.sent).toEqual(['\x1b[?997;2n'])
    expect(pane.askDecrqm()).toBe('\x1b[?2031;1$y')
  })
})

describe('a terminal reset', () => {
  // DECRQM already answers reset after RIS or DECSTR; theme flips must stop with it.
  it.each([
    ['RIS', ['\x1bc']],
    ['DECSTR split across chunks', ['\x1b[!', 'p']],
    // xterm soft-resets on DECSTR whatever its parameters.
    ['DECSTR with a parameter', ['\x1b[0!p']],
    ['DECSTR with a parameter, split inside it', ['\x1b[0', '!p']]
  ])('withdraws the pane’s subscription (%s)', (_name, chunks) => {
    const pane = subscribedPane('pty-reset')
    for (const chunk of chunks) {
      pane.session.observeLiveMode2031Chunk(chunk)
    }

    pane.flipToLight()
    expect(pane.sent).toEqual([])
  })
})
