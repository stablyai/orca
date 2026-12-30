import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import * as split from '../../layout/split/deferred-split-pane-handoff'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../../pty-transport/remote/remote-runtime-pty-transport-test-harness'
import { SSH_SESSION_EXPIRED_ERROR } from '../../pty-transport/host-ownership/ssh-session-gone-verdict'
import type { MultiplexSubscriptionCallbacks } from '../../pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const storeState = vi.hoisted(() => ({
  settings: {},
  agentStatusByPaneKey: new Map(),
  terminalPaneStartsByPaneKey: {},
  terminalLayoutsByTabId: {}
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => storeState, subscribe: () => () => {} }
}))
vi.mock('./codex-pane-stale', () => ({ isCodexPaneStale: () => false }))
vi.mock('../startup/cold-restore-resume-startup', () => ({
  findColdRestoreResumeSource: () => null
}))
vi.mock('../spawn/main-starts-pane', () => ({ mainStartsPane: () => false }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
  subscribeFrameCount,
  resetRemoteRuntimeTransport
} = createRemoteRuntimeTransportMocks({
  getCallbacks: () => subscriptionCallbacks,
  setCallbacks: (callbacks) => {
    subscriptionCallbacks = callbacks
  },
  getResolvedPaneHandle: () => resolvedPaneHandle,
  setResolvedPaneHandle: (handle) => {
    resolvedPaneHandle = handle
  }
})

function sentText(): string {
  return subscriptionSendBinary.mock.calls
    .map(([bytes]) => decodeTerminalStreamFrame(bytes))
    .filter((frame) => frame?.opcode === TerminalStreamOpcode.Input)
    .map((frame) => decodeTerminalStreamText(frame!.payload))
    .join('')
}

async function openPane(direct = false, input: Partial<ConnectPanePtySession['deps']> = {}) {
  const { createIpcPtyTransport } = await import('../../pty-transport/ipc/pty-transport')
  const { createRemoteRuntimePtyTransport } =
    await import('../../pty-transport/remote-runtime/remote-runtime-pty-transport')
  const { buildPaneTransportOptions } = await import('../pane-transport-options')
  const { installPtyInputForward } = await import('./pty-input-forward')
  const noop = (): void => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the key path reads.
  const session = {
    cacheKey: 'web-terminal-host-tab-1:pane:1',
    deps: {
      ...input,
      tabId: 'web-terminal-host-tab-1',
      worktreeId: 'wt-1',
      replayingPanesRef: { current: new Map() },
      isActiveRef: { current: true },
      isVisibleRef: { current: true },
      paneTransportsRef: { current: new Map() }
    },
    pane: {
      id: 1,
      leafId: 'pane:1',
      terminal: { options: {}, onData: () => ({ dispose: noop }), element: undefined }
    },
    getSleepingRecordForPane: () => null,
    clearPendingTerminalInputIntent: noop,
    pendingTerminalInputIntentFor: () => null,
    inferIntentFromExactTerminalInput: () => null,
    noteTerminalInputForPty: noop,
    viewportClaim: { claimForUserActivity: noop },
    markAcceptedTerminalInputSent: noop,
    observeAcceptedShellCommandInput: noop,
    observeAcceptedTerminalInput: noop,
    observeSentTerminalInputIntent: noop,
    requestRecoveryForUndeliverableInput: noop,
    gridDriftProbe: { schedule: noop }
  } as unknown as ConnectPanePtySession
  const transport = direct
    ? createIpcPtyTransport(buildPaneTransportOptions(session))
    : createRemoteRuntimePtyTransport('env-1', buildPaneTransportOptions(session))
  onTestFinished(() => transport.destroy?.())
  session.transport = transport
  installPtyInputForward(session)
  const typeKeys = (text: string): void => {
    for (const key of text) {
      session.forwardPtyInput(key, true)
    }
  }
  const insert = (text: string): void => session.forwardPtyInput(text, true)
  const attach = (): void =>
    transport.attach({
      existingPtyId: direct ? 'local-1' : toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
  return { transport, attach, typeKeys, insert, tabId: session.deps.tabId }
}

async function completeSubscribe(count: number): Promise<void> {
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(count))
  const { streamId } = latestSubscribePayload()
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
}

function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => void vi.useRealTimers())
}

/** Types `before` at the old screen, then lets the host bind `boundHandle`. */
async function reopenOnto(boundHandle: string, before: string) {
  const pane = await openPane()
  resolvedPaneHandle = boundHandle
  pane.attach()
  pane.typeKeys(before)
  await completeSubscribe(1)
  await vi.waitFor(() => expect(pane.transport.isConnected()).toBe(true))
  return pane
}

/** The desktop stays open: `before` is typed while the link is down, then the host returns `boundHandle`. */
async function reconnectOnto(boundHandle: string, before: string) {
  const pane = await openPane()
  pane.attach()
  await completeSubscribe(1)
  await vi.waitFor(() => expect(pane.transport.isConnected()).toBe(true))
  resolvedPaneHandle = boundHandle
  subscriptionCallbacks?.onClose?.()
  pane.typeKeys(before)
  await completeSubscribe(2)
  await vi.waitFor(() => expect(pane.transport.isHoldingInput?.()).toBe(false))
  return pane
}

describe.each([
  ['a reopened desktop', reopenOnto],
  ['a desktop that stayed open', reconnectOnto]
])('a line typed across the bind of a replaced terminal, on %s', (_name, bindOnto) => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
  })

  it('never runs the rest of a line whose start was dropped, however long it is', async () => {
    fakeClock()
    const pane = await bindOnto('terminal-2', 'echo one; ec')
    for (const key of 'ho two; echo a long tail') {
      vi.advanceTimersByTime(400)
      pane.typeKeys(key)
    }
    pane.typeKeys('\r')
    pane.typeKeys('echo next\r')
    await vi.waitFor(() => expect(sentText()).toContain('echo next\r'))
    expect(sentText()).toBe('echo next\r')
  })

  it.each([
    ['key by key', 'echo old\r', false],
    ['at once', 'echo old\r', true],
    ['with nothing typed before', '', true]
  ])('delivers a line started after the bind whole, %s', async (_how, before, atOnce) => {
    const pane = await bindOnto('terminal-2', before)
    if (atOnce) {
      pane.insert('echo new')
      pane.insert('\r')
    } else {
      pane.typeKeys('echo new\r')
    }
    await vi.waitFor(() => expect(sentText()).toBe('echo new\r'))
  })
})

it('drops the rest of a line when the host replaces a terminal whose SSH session expired', async () => {
  resetRemoteRuntimeTransport()
  const pane = await reopenOnto('terminal-1', '')
  const answer = runtimeCall.getMockImplementation()!
  runtimeCall.mockImplementation(async (request: { method: string }) =>
    request.method === 'terminal.recoverPane'
      ? { ok: true, result: { terminal: { handle: 'terminal-2' } } }
      : answer(request)
  )
  pane.typeKeys('echo one; ec')
  await vi.waitFor(() => expect(sentText()).toBe('echo one; ec'))
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: {
      type: 'error',
      streamId: latestSubscribePayload().streamId,
      message: SSH_SESSION_EXPIRED_ERROR
    }
  })
  await completeSubscribe(2)
  pane.typeKeys('ho two\recho next\r')
  await vi.waitFor(() => expect(sentText()).toContain('echo next\r'))
  expect(sentText()).toBe('echo one; ececho next\r')
})

describe('direct backend pane', () => {
  let availability: (open: boolean) => void
  let received: string

  beforeEach(() => {
    received = ''
    const subscribe = () => () => {}
    const pty = {
      onInputAvailability(listener: (open: boolean) => void) {
        availability = listener
        listener(true)
      },
      refuseUnboundInput: () => true,
      onData: subscribe,
      onExit: subscribe,
      onReplay: subscribe,
      resize() {},
      kill() {},
      write(_id: string, data: string) {
        received += data
      }
    }
    vi.stubGlobal('window', { api: { pty } })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
  })

  it('keeps the new line typed after a core restart while still awaiting attach', async () => {
    const key = makePaneKey('web-terminal-host-tab-1', '11111111-1111-4111-8111-111111111111')
    const owner = split.beginDeferredSplitPaneHandoff(key, Promise.resolve('/'))
    onTestFinished(() => split.discardDeferredSplitPaneHandoffForKey(key))
    const pane = await openPane(true, split.deferredSplitPaneConnectionInput(owner))
    pane.typeKeys('old\r')
    availability(false)
    availability(true)
    pane.typeKeys('fresh\r')
    const held = split.claimDeferredSplitPaneHandoff(key)?.preconnectInput
    expect(held?.map((x) => x.data).join('')).toBe('fresh\r')
    pane.attach()
    await vi.waitFor(() => expect(received).toBe('fresh\r'))
  })

  it('blocks the suffix and Enter after a slow endpoint replacement', async () => {
    fakeClock()
    const { armTerminalInputQuarantine } = await import('../../input/terminal-input-quarantine')
    const pane = await openPane(true)
    armTerminalInputQuarantine(pane.tabId)
    vi.advanceTimersByTime(1000)
    pane.attach()
    pane.typeKeys('suffix\rnext\r')
    await vi.waitFor(() => expect(received).toBe('next\r'))
  })
})
