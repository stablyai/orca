import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isTerminalInputTooLarge } from '#shared/terminal/input/terminal-input'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { withEarlyPasteQueue } from '../../input/paste/early-paste-queue'
import { pasteTextIntoTerminalPane } from '../../input/paste/terminal-pane-paste-dispatch'
import { TERMINAL_PASTE_DIRECT_MAX_BYTES } from '../../input/paste/terminal-paste-limits'
import type { PtyCallbacks, PtyTransport } from '../../pty-transport/pty-transport-types'
import { ptyDataSidecars } from '../../pty-transport/shutdown/pty-shutdown-data-suspension'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { dropsBlockedPaste } from '../input/pty-input-forward'
import { installAgentPreReadyTypedDraft } from './agent-pre-ready-typed-draft'

const mocks = vi.hoisted(() => {
  const droppedDrafts: string[] = []
  return { droppedDrafts, store: { agentStatusByPaneKey: new Map() } }
})
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.store, subscribe: () => () => {} }
}))
vi.mock('../input/codex-pane-stale', () => ({ isCodexPaneStale: () => false }))
vi.mock('@/lib/agent-session/launch/prompt/launch-agent-paste-timeout-notice', () => ({
  createPasteReadinessTimeoutNotice: ({ droppedText }: { droppedText: string }) => ({
    onTimeout: () => mocks.droppedDrafts.push(droppedText)
  })
}))

const PASTE_MODE_ON = '\x1b[?2004h'
const AGENT_STARTS = `demo$ ${PASTE_MODE_ON}agent\r\n\x1b[?2004l`
const AGENT_READY_QUIET_MS = 1500

// A fresh id each time: a blocked terminal keeps its input lock.
let paneCount = 0

/** A new terminal that starts an agent, with 'typed early' typed before it was bound. */
function openAgentPane() {
  const boundId = `pty-${++paneCount}`
  const sent: string[] = []
  const terminal = {
    modes: { bracketedPasteMode: false },
    buffer: { active: { cursorX: 0 } },
    options: { ignoreBracketedPasteMode: false },
    input: (data: string) => sent.push(data),
    paste: (data: string) => sent.push(data)
  }
  let callbacks: PtyCallbacks = {}
  let ptyId: string | null = null
  const inner: PtyTransport = {
    connect: () => {},
    attach: (options) => {
      callbacks = options.callbacks
    },
    disconnect: () => {},
    sendInput: (data) => sent.push(data) > 0,
    sendInputAccepted: async (data) => sent.push(data) > 0,
    sendInputImmediate: () => true,
    resize: () => true,
    isConnected: () => ptyId !== null,
    getPtyId: () => ptyId
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the draft and the paste checks read.
  const session = {
    cacheKey: 'tab-1:leaf-1',
    disposed: false,
    deps: { tabId: 'tab-1', worktreeId: 'wt-1' },
    paneStartup: { command: 'claude' },
    startupDraftAgent: 'claude',
    ownsStartupDraftPaste: false,
    dropsInput: () => false,
    requestRecoveryForUndeliverableInput: () => {}
  } as unknown as ConnectPanePtySession
  const transport = withEarlyPasteQueue(inner, {
    terminal,
    isWindowsHost: () => false,
    dropsPaste: (text) =>
      !isTerminalInputTooLarge(text, TERMINAL_PASTE_DIRECT_MAX_BYTES) &&
      dropsBlockedPaste(session, text),
    takeStartedOnServer: () => false,
    whenOutputParsed: async () => {},
    onRefused: () => {},
    onReplaced: () => {},
    followsWake: () => false,
    releasePreconnectInput: () => true
  })
  session.transport = transport
  installAgentPreReadyTypedDraft(session)

  session.captureAgentPreReadyInput('typed early', true)
  ptyId = boundId
  transport.attach({ existingPtyId: boundId, callbacks: {} })
  transport.earlyPaste?.shellStarted(boundId, true)
  session.onAgentPreReadyDraftPtyBound(boundId, true)
  return {
    sent,
    boundId,
    print: (data: string) => {
      callbacks.onData?.(data)
      ptyDataSidecars.get(boundId)?.forEach((watcher) => watcher(data))
    },
    type: (data: string) => transport.sendInput(data, 'driving'),
    paste: (text: string) =>
      pasteTextIntoTerminalPane({
        pane: { id: 1, leafId: 'leaf-1', terminal },
        text,
        source: 'paste-event',
        ptyId: boundId,
        runtime: { platform: 'darwin', runtimeKey: boundId, kind: 'local' },
        transport,
        inputKind: 'driving',
        isTargetCurrent: () => true,
        canContinue: () => true
      })
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.droppedDrafts.length = 0
  const pty = new Proxy({}, { get: () => () => () => {} })
  vi.stubGlobal('window', { api: { pty }, setTimeout, clearTimeout })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([
  ['small paste', 'before', 'fix this\nplease\n'],
  ['large paste', 'before', `${'a'.repeat(100_000)}\n`],
  ['small paste', 'while', 'fix this\nplease\n'],
  ['large paste', 'while', `${'a'.repeat(100_000)}\n`]
])('does not block a %s held %s the draft waits its turn', async (_name, held, text) => {
  const pane = openAgentPane()
  let endOtherWrite = () => {}
  if (held === 'while') {
    void runTerminalPtyInputTransaction(
      pane.boundId,
      () => new Promise<void>((resolve) => (endOtherWrite = resolve))
    )
  }
  const pasted = pane.paste(text)
  pane.print(AGENT_STARTS)
  await vi.advanceTimersByTimeAsync(AGENT_READY_QUIET_MS)
  endOtherWrite()
  await pasted
  pane.print(PASTE_MODE_ON)
  pane.type('hello')
  pane.type('\r')
  await vi.advanceTimersByTimeAsync(100)

  expect(pane.sent.join('')).toBe(`\x1b[200~${text.replaceAll('\n', '\r')}\x1b[201~hello\r`)
  expect(mocks.droppedDrafts).toEqual(['typed early'])
})

it('does not follow a held paste that was already sent', async () => {
  const pane = openAgentPane()
  await pane.paste('fix this\nplease\n')
  pane.print(PASTE_MODE_ON)
  await vi.advanceTimersByTimeAsync(AGENT_READY_QUIET_MS)

  expect(pane.sent).toEqual(['\x1b[200~fix this\rplease\r\x1b[201~'])
  expect(mocks.droppedDrafts).toEqual(['typed early'])
})
