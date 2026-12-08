// @vitest-environment happy-dom

import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { createRemoteRuntimeTransportMocks } from '../pty-transport/remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import type { ConnectPanePtySession } from '../pty-connection/connect-pane-pty-session'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  runtimeSubscribe,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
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

const CHIP_TEXT = 'Sized for another window'
const PANE_GRID = { cols: 132, rows: 40 }
const HOST_GRID = { cols: 80, rows: 24 }

let windowFocused = true

beforeEach(() => {
  resetRemoteRuntimeTransport()
  // Why: the harness replaces `window`; keep happy-dom's window and graft the runtime API doubles onto it.
  vi.unstubAllGlobals()
  Object.assign(window, {
    api: { runtimeEnvironments: { call: runtimeCall, subscribe: runtimeSubscribe } }
  })
  windowFocused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => windowFocused)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function claimFrameCount(): number {
  return subscriptionSendBinary.mock.calls.filter(
    ([bytes]) => decodeTerminalStreamFrame(bytes)?.opcode === TerminalStreamOpcode.ClaimViewport
  ).length
}

async function emitFitOverride(
  streamId: number,
  mode: 'remote-desktop-fit' | 'desktop-fit',
  grid: { cols: number; rows: number }
): Promise<void> {
  await act(async () => {
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: { type: 'fit-override-changed', streamId, mode, ...grid }
    })
  })
}

/** Mounts a remote pane wired like production: real transport, real auto-claim listener, real chip portal. */
async function mountRemotePane({ visible }: { visible: boolean }) {
  const { createRemoteRuntimePtyTransport } =
    await import('../pty-transport/remote-runtime/remote-runtime-pty-transport')
  const { installPaneViewportClaim } =
    await import('../pty-connection/geometry/pane-viewport-claim')
  const { TerminalPaneMobileDriverPortals } = await import('./TerminalPaneMobileDriverPortals')
  const { useMobileOverlayTicks } = await import('./use-mobile-overlay-ticks')

  const transport: PtyTransport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    leafId: 'pane:1'
  })
  onTestFinished(() => transport.destroy?.())
  const container = document.createElement('div')
  document.body.appendChild(container)
  const pane = {
    id: 1,
    leafId: 'pane:1',
    container,
    fitAddon: { proposeDimensions: () => PANE_GRID },
    terminal: { ...PANE_GRID, focus: vi.fn() }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installPaneViewportClaim reads only these session fields.
  const session = {
    pane,
    transport,
    deps: { isVisibleRef: { current: visible }, paneLastThemeModeRef: { current: new Map() } },
    catchUpMode2031: vi.fn(),
    pendingVisibleRemoteViewportClaim: false,
    visibleRemoteViewportClaimPtyId: null
  } as unknown as ConnectPanePtySession
  installPaneViewportClaim(session)
  onTestFinished(() => session.unsubscribeFitOverrideChange?.())

  let chipEverShown = false
  const observer = new MutationObserver(() => {
    chipEverShown ||= container.textContent?.includes(CHIP_TEXT) ?? false
  })
  observer.observe(container, { childList: true, subtree: true, characterData: true })
  onTestFinished(() => observer.disconnect())

  function Surface(): React.JSX.Element {
    const paneTransportsRef = useRef(new Map([[1, transport]]))
    const managerRef = useRef(null)
    useMobileOverlayTicks({ managerRef, paneTransportsRef })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the portals read only these controller fields.
    const controller = {
      activePane: pane,
      chatLeafId: null,
      effectiveChatViewMode: null,
      isActive: true,
      isVisible: true,
      managedPanes: [pane],
      paneTransportsRef,
      restoreAllTerminalFits: vi.fn(),
      restorePaneTerminalFit: vi.fn(),
      searchOpen: false
    } as unknown as TerminalPaneController
    return <TerminalPaneMobileDriverPortals controller={controller} />
  }

  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: PANE_GRID.cols,
    rows: PANE_GRID.rows,
    callbacks: {}
  })
  await vi.waitFor(() => expect(subscriptionCallbacks).not.toBeNull())
  await vi.waitFor(() => expect(latestSubscribePayload().streamId).toBeGreaterThan(0))
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  render(<Surface />)
  return {
    streamId,
    chipShown: () => container.textContent?.includes(CHIP_TEXT) ?? false,
    chipEverShown: () => chipEverShown
  }
}

describe('held-size chip around a fresh remote pane claim', () => {
  it('never renders while the pane auto-claims a host that had no owner', async () => {
    const pane = await mountRemotePane({ visible: true })
    // The host reports its spawn size as held because no one owns the fresh PTY yet.
    await emitFitOverride(pane.streamId, 'remote-desktop-fit', HOST_GRID)
    expect(claimFrameCount()).toBe(1)
    expect(pane.chipShown()).toBe(false)
    await emitFitOverride(pane.streamId, 'desktop-fit', PANE_GRID)
    expect(pane.chipShown()).toBe(false)
    expect(pane.chipEverShown()).toBe(false)
  })

  it('shows when a peer takes the size after the claim was answered', async () => {
    const pane = await mountRemotePane({ visible: true })
    await emitFitOverride(pane.streamId, 'remote-desktop-fit', HOST_GRID)
    await emitFitOverride(pane.streamId, 'desktop-fit', PANE_GRID)
    await emitFitOverride(pane.streamId, 'remote-desktop-fit', HOST_GRID)
    expect(claimFrameCount()).toBe(1)
    expect(pane.chipShown()).toBe(true)
  })

  it('shows on a hidden pane that does not claim', async () => {
    const pane = await mountRemotePane({ visible: false })
    await emitFitOverride(pane.streamId, 'remote-desktop-fit', HOST_GRID)
    expect(claimFrameCount()).toBe(0)
    expect(pane.chipShown()).toBe(true)
  })

  it('shows on an unfocused window that does not claim', async () => {
    windowFocused = false
    const pane = await mountRemotePane({ visible: true })
    await emitFitOverride(pane.streamId, 'remote-desktop-fit', HOST_GRID)
    expect(claimFrameCount()).toBe(0)
    expect(pane.chipShown()).toBe(true)
  })
})
