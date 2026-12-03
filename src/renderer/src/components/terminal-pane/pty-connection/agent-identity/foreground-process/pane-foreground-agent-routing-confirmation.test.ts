import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../../input/keyboard/terminal-ctrl-enter'
import {
  agentUsesWindowsConptyCsiURouting,
  shouldSkipVisibleForegroundSamplingForLiveHook
} from '../windows-conpty-routing-policy'
import { createPaneForegroundAgentTracker } from './pane-foreground-agent-tracker'

const VISIBLE_PTY_SETTLE_MS = 350

describe('Windows ConPTY CSI-u foreground routing confirmation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('confirms and trusts CSI-u routing for an unseeded visible-pty read discovering Claude', async () => {
    let published: PaneForegroundAgentEntry | undefined
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()
    const readForegroundProcess = vi.fn(async () => 'claude')
    const confirmForegroundProcess = vi.fn(async () => 'claude')

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess,
      confirmForegroundProcess,
      publish: (entry) => {
        published = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    expect(confirmForegroundProcess).toHaveBeenCalledWith('pty-1')
    expect(published).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    })
    expect(settled).toHaveBeenCalledWith('agent')
    // Non-explicit Claude task title still authorizes CSI-u Ctrl+Enter via confirmed process trust.
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
        'tab:leaf',
        'History of lighthouses'
      )
    ).toBe(true)
  })

  it('rejects a stale cached agent when fresh confirmation proves the shell is in front', async () => {
    const publish = vi.fn<(entry: PaneForegroundAgentEntry) => void>()
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: async () => 'pwsh.exe',
      publish,
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    expect(publish).not.toHaveBeenCalled()
    expect(settled).toHaveBeenCalledWith('inconclusive')
  })

  it('keeps display identity untrusted and retries later when confirmation is inconclusive', async () => {
    let published: PaneForegroundAgentEntry | undefined
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: async () => null,
      publish: (entry) => {
        published = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    expect(published).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })
    expect(settled).toHaveBeenCalledWith('inconclusive')
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
        'tab:leaf',
        'History of lighthouses'
      )
    ).toBe(false)
  })

  it('fences an in-flight confirmation if the PTY rebinds before confirmation resolves', async () => {
    let ptyId: string | null = 'pty-1'
    let resolveConfirm: (value: string | null) => void = () => {}
    const publish = vi.fn<(entry: PaneForegroundAgentEntry) => void>()
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => ptyId,
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: () =>
        new Promise<string | null>((resolve) => {
          resolveConfirm = resolve
        }),
      publish,
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    ptyId = 'pty-2'
    resolveConfirm('claude')
    await vi.advanceTimersByTimeAsync(1)

    expect(publish).not.toHaveBeenCalled()
    expect(settled).toHaveBeenCalledWith('inconclusive')
  })

  it('only lets live hook icons suppress confirmation when local Windows ConPTY CSI-u routing is not needed', () => {
    expect(
      shouldSkipVisibleForegroundSamplingForLiveHook({
        forceRoutingConfirmation: false,
        hasLiveHookAgentIcon: true,
        hookAgent: 'claude',
        isLocalWindowsConpty: true
      })
    ).toBe(false)
    expect(
      shouldSkipVisibleForegroundSamplingForLiveHook({
        forceRoutingConfirmation: false,
        hasLiveHookAgentIcon: true,
        hookAgent: 'claude',
        isLocalWindowsConpty: false
      })
    ).toBe(true)
    expect(
      shouldSkipVisibleForegroundSamplingForLiveHook({
        forceRoutingConfirmation: false,
        hasLiveHookAgentIcon: true,
        hookAgent: 'codex',
        isLocalWindowsConpty: true
      })
    ).toBe(true)
    expect(
      shouldSkipVisibleForegroundSamplingForLiveHook({
        forceRoutingConfirmation: true,
        hasLiveHookAgentIcon: true,
        hookAgent: 'codex',
        isLocalWindowsConpty: false
      })
    ).toBe(false)
  })
})
