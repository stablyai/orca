import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import type { TerminalSideEffectBatch } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import {
  INITIAL_MODE_2031_REPLY_SCAN_STATE,
  type TerminalColorSchemeMode
} from '../../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { maybePushMode2031Flip } from '../../emulation/terminal-mode-2031-replies'
import { installMode2031StatusQueryReplies } from '../../emulation/terminal-mode-2031-status-query'
import { resetPtyMode2031DeliveriesForTests } from '../../emulation/pty-mode-2031-delivery'
import { bindPaneSideEffectFacts } from '../output/pane-side-effect-facts'
import {
  bindHiddenPaneMode2031Facts,
  bindLivePaneMode2031Observation,
  bindPaneMode2031Reset
} from './pane-mode-2031-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const appearance = vi.hoisted(() => ({ prefersDark: true, fitOverridePtyIds: new Set<string>() }))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ settings: { theme: 'system' } }) }
}))
vi.mock('@/lib/terminal/appearance/terminal-theme', () => ({
  getSystemPrefersDark: () => appearance.prefersDark
}))
vi.mock('@/lib/pane-manager/terminal-fit/mobile-fit-overrides', () => ({
  getFitOverrideForPty: (ptyId: string) =>
    appearance.fitOverridePtyIds.has(ptyId) ? { mode: 'mobile-fit', cols: 80, rows: 24 } : null
}))

const DARK = '\x1b[?997;1n'
const LIGHT = '\x1b[?997;2n'

/** One mount of a pane on `ptyId`: its own registries, as a remount or reveal gets fresh ones. */
function mountPane(ptyId: string) {
  const sent: string[] = []
  const state = { connected: true }
  const transport = {
    getPtyId: () => ptyId,
    isConnected: () => state.connected,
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
  return {
    session,
    sent,
    state,
    /** What applyTerminalAppearance does for a mounted pane on an appearance change. */
    pushAppearance: () =>
      maybePushMode2031Flip(
        1,
        appearance.prefersDark ? 'dark' : 'light',
        transport,
        paneMode2031,
        paneLastThemeMode
      ),
    /** Same-PTY reattach: the pane's registry is wiped, then main's snapshot re-seeds it. */
    reattach: (ownerSubscribed: boolean) => {
      session.clearPaneMode2031State()
      if (ownerSubscribed) {
        session.restoreMode2031Subscription(ptyId, true)
      }
    }
  }
}

/** The DECRQM handler a fresh xterm gets on mount, seeded from the pane registry as installPaneCapabilityReplies does. */
function installPaneDecrqm(session: ConnectPanePtySession): () => string | undefined {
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
    subscribed: session.deps.paneMode2031Ref.current.get(session.pane.id) === true
  })
  session.terminalCapabilityRepliesDisposable = {
    ...mode2031,
    replyPrimaryDeviceAttributesQuery: () => false
  }
  return () => {
    void query?.([2031])
    return replies.pop()
  }
}

/** A visible pane whose real xterm parses its output and answers DECRQM. */
function mountPaneWithXterm(ptyId: string, subscribed: boolean) {
  const pane = mountPane(ptyId)
  const terminal = new Terminal({ allowProposedApi: true })
  // The session is an open bag; these installers read only the pane's id and terminal.
  Reflect.set(pane.session, 'pane', { id: 1, terminal })
  const replies: string[] = []
  pane.session.terminalCapabilityRepliesDisposable = installMode2031StatusQueryReplies({
    parser: terminal.parser,
    sendInput: (data) => void replies.push(data),
    isReplaying: () => false,
    subscribed
  })
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  return { ...pane, terminal, replies, write }
}

beforeEach(() => {
  appearance.prefersDark = true
  appearance.fitOverridePtyIds.clear()
  resetPtyMode2031DeliveriesForTests()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mode-2031 subscription across reattach, park and reveal', () => {
  it('keeps reporting OS flips after a same-PTY reattach', () => {
    const pane = mountPane('pty-reattach')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    // The program was told nothing on subscribe (#9993) and the mode has not changed since.
    pane.reattach(true)
    expect(pane.sent).toEqual([])

    appearance.prefersDark = false
    pane.pushAppearance()
    expect(pane.sent).toEqual([LIGHT])
  })

  it('catches a parked pane up exactly once on reveal', () => {
    const before = mountPane('pty-parked')
    before.session.observeLiveMode2031Chunk('\x1b[?2031h')
    // Park: the pane unmounts, so nothing hears the flip.
    before.session.disposed = true
    appearance.prefersDark = false

    const revealed = mountPane('pty-parked')
    revealed.session.restoreMode2031Subscription('pty-parked', true)
    expect(revealed.sent).toEqual([LIGHT])
    // A later appearance reapply with the same mode, or a reconnect, owes nothing more.
    revealed.pushAppearance()
    revealed.session.catchUpMode2031()
    expect(revealed.sent).toEqual([LIGHT])
  })

  it('delivers a flip that happened while disconnected once the stream connects', () => {
    const pane = mountPane('pty-offline')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    pane.state.connected = false
    appearance.prefersDark = false
    pane.pushAppearance()
    // Reconnect re-attaches the same PTY before the stream is up: the report stays owed.
    pane.reattach(true)
    expect(pane.sent).toEqual([])

    pane.state.connected = true
    pane.session.catchUpMode2031()
    expect(pane.sent).toEqual([LIGHT])
  })

  it('holds the catch-up while another viewer fits the PTY, and sends it on release', () => {
    const before = mountPane('pty-held')
    before.session.observeLiveMode2031Chunk('\x1b[?2031h')
    before.session.disposed = true
    appearance.prefersDark = false
    appearance.fitOverridePtyIds.add('pty-held')

    const revealed = mountPane('pty-held')
    revealed.session.restoreMode2031Subscription('pty-held', true)
    expect(revealed.sent).toEqual([])

    appearance.fitOverridePtyIds.delete('pty-held')
    revealed.session.catchUpMode2031()
    expect(revealed.sent).toEqual([LIGHT])
  })

  it('sends nothing after the program withdrew, even across a reattach', () => {
    const pane = mountPane('pty-withdrawn')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031l')
    // Main's snapshot no longer reports a subscription; a stream-ordered image says so outright.
    pane.reattach(false)
    pane.session.restoreMode2031Subscription('pty-withdrawn', false)

    appearance.prefersDark = false
    pane.pushAppearance()
    pane.session.catchUpMode2031()
    expect(pane.sent).toEqual([])
  })

  it('reports the current mode once when this window never saw what the program was told', () => {
    appearance.prefersDark = false
    const pane = mountPane('pty-unseen')
    pane.session.restoreMode2031Subscription('pty-unseen', true)
    expect(pane.sent).toEqual([LIGHT])

    appearance.prefersDark = true
    pane.pushAppearance()
    expect(pane.sent).toEqual([LIGHT, DARK])
  })

  it('answers DECRQM from the owner’s re-seed on a remounted xterm that never parsed the DECSET', () => {
    const before = mountPane('pty-decrqm')
    before.session.observeLiveMode2031Chunk('\x1b[?2031h')
    before.session.disposed = true

    const remounted = mountPane('pty-decrqm')
    const askDecrqm = installPaneDecrqm(remounted.session)
    expect(askDecrqm()).toBe('\x1b[?2031;2$y')
    remounted.session.restoreMode2031Subscription('pty-decrqm', true)
    expect(askDecrqm()).toBe('\x1b[?2031;1$y')

    // A reattach after the program withdrew out of this xterm's sight answers reset again.
    remounted.reattach(false)
    remounted.session.restoreMode2031Subscription('pty-decrqm', false)
    expect(askDecrqm()).toBe('\x1b[?2031;2$y')
  })

  it('retires a snapshot restore on a visible pane once main reports the withdrawal', () => {
    const pane = mountPane('pty-visible-withdraw')
    const askDecrqm = installPaneDecrqm(pane.session)
    pane.session.restoreMode2031Subscription('pty-visible-withdraw', true)
    expect(pane.sent).toEqual([DARK])
    expect(askDecrqm()).toBe('\x1b[?2031;1$y')
    // The pane is not hidden-gated, yet the fact must still clear what the restore re-seeded; its DECRQM answer
    // moves when the withdrawal's bytes parse.
    pane.session.handleMode2031UnsubscribeFact()

    appearance.prefersDark = false
    pane.pushAppearance()
    pane.session.catchUpMode2031()
    expect(pane.sent).toEqual([DARK])
  })

  it('lets a subscribe fact set the DECRQM answer only where the xterm never parses the bytes', () => {
    const visible = mountPane('pty-fact-visible')
    const askVisible = installPaneDecrqm(visible.session)
    // A visible xterm answers in parse order; a fact can arrive before the bytes behind it parse.
    visible.session.handleMode2031SubscribeFact()
    expect(askVisible()).toBe('\x1b[?2031;2$y')

    const gated = mountPane('pty-fact-gated')
    gated.session.isHiddenDeliveryGateManagedPty = () => true
    const askGated = installPaneDecrqm(gated.session)
    gated.session.handleMode2031SubscribeFact()
    expect(askGated()).toBe('\x1b[?2031;1$y')
  })

  it('ignores main’s slower snapshot once the pane scanned a withdrawal after asking for it', async () => {
    const snapshot = Promise.withResolvers<TerminalSideEffectBatch>()
    vi.stubGlobal('window', { api: { pty: { getSideEffectSnapshot: () => snapshot.promise } } })
    const pane = mountPane('pty-snapshot-race')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    pane.session.mainSideEffectAuthority = true
    bindPaneSideEffectFacts(pane.session)
    // Reattach: the registry is wiped and main's snapshot is requested.
    pane.session.clearPaneMode2031State()
    pane.session.registerSideEffectFactConsumerForPty('pty-snapshot-race')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031l')
    appearance.prefersDark = false

    snapshot.resolve({
      ptyId: 'pty-snapshot-race',
      seq: 1,
      replay: true,
      facts: [],
      mode2031Subscribed: true
    })
    await snapshot.promise
    await Promise.resolve()
    pane.pushAppearance()
    expect(pane.sent).toEqual([])
    pane.session.dropSideEffectFactConsumer()
  })

  it('answers a query ahead of a withdrawal in its chunk as set, though the fact came first', async () => {
    const pane = mountPaneWithXterm('pty-query-first', true)
    // Main sends the chunk's facts before its bytes.
    pane.session.handleMode2031UnsubscribeFact()
    await pane.write('\x1b[?2031$p\x1b[?2031l')
    await pane.write('\x1b[?2031$p')
    expect(pane.replies).toEqual(['\x1b[?2031;1$y', '\x1b[?2031;2$y'])
  })

  it('answers DECRQM from a live DECSET whose bytes a restore image covered and discarded', async () => {
    const pane = mountPaneWithXterm('pty-covered-decset', false)
    // Scanned on arrival, then dropped: the image the restore painted already holds what it drew.
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    pane.session.syncMode2031StatusToPane()
    await pane.write('\x1b[?2031$p')
    expect(pane.replies).toEqual(['\x1b[?2031;1$y'])
  })

  it('answers from a restored image after the older output still queued ahead of it', async () => {
    const pane = mountPaneWithXterm('pty-queued-withdraw', false)
    // An earlier chunk's withdrawal has not parsed when the image (owner: subscribed) arrives.
    pane.terminal.write('\x1b[?2031h\x1b[?2031l')
    pane.session.restoreMode2031Subscription('pty-queued-withdraw', true)
    await pane.write('\x1b[?2031$p')
    expect(pane.replies).toEqual(['\x1b[?2031;1$y'])
  })

  it.each(['bytes', 'a fact'])(
    'still owes a remounted pane the flip its program missed when %s repeat the subscription',
    (source) => {
      const before = mountPane('pty-repeat')
      before.session.observeLiveMode2031Chunk('\x1b[?2031h')
      before.session.disposed = true
      appearance.prefersDark = false

      const remounted = mountPane('pty-repeat')
      if (source === 'bytes') {
        remounted.session.observeLiveMode2031Chunk('\x1b[?2031h')
      } else {
        remounted.session.handleMode2031SubscribeFact()
      }
      remounted.session.restoreMode2031Subscription('pty-repeat', true)
      expect(remounted.sent).toEqual([LIGHT])
    }
  )

  it('keeps a live subscription’s seed when a snapshot restore lands after it', () => {
    const pane = mountPane('pty-live-first')
    pane.session.observeLiveMode2031Chunk('\x1b[?2031h')
    pane.session.restoreMode2031Subscription('pty-live-first', true)
    expect(pane.sent).toEqual([])
  })
})
