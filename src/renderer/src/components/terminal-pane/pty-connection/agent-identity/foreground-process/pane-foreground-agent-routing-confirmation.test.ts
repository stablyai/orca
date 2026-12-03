import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { FOREGROUND_COMMAND_READS } from '../../../../../../../shared/terminal/pty/foreground/foreground-command-settle'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../../input/keyboard/terminal-ctrl-enter'
import {
  agentUsesWindowsConptyCsiURouting,
  createVisibleForegroundSampler,
  HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS,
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
    const confirmForegroundProcess = vi.fn(async () => 'claude')

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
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
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
        'tab:leaf',
        'History of lighthouses'
      )
    ).toBe(true)
  })

  it('retries an inconclusive confirmation on the bounded ladder and recovers when Claude confirms', async () => {
    let published: PaneForegroundAgentEntry | undefined
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()
    const confirmForegroundProcess = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('claude')

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess,
      publish: (entry) => {
        published = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(settled).not.toHaveBeenCalled()
    expect(published).toBeUndefined()

    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.retryDelaysMs[0])
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(2)
    expect(published).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    })
    expect(settled).toHaveBeenCalledWith('agent')
  })

  it('vetoes stale explicit agent titles when fresh confirmation proves a shell is in front', async () => {
    let published: PaneForegroundAgentEntry | undefined
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: async () => 'pwsh.exe',
      publish: (entry) => {
        published = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    expect(published).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(settled).toHaveBeenCalledWith('inconclusive')
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)
  })

  it('schedules confirmed command-finished check instead of latching shell when 133;D lands mid-confirm', async () => {
    let resolveConfirm: (value: string | null) => void = () => {}
    const published: PaneForegroundAgentEntry[] = []
    const confirmForegroundProcess = vi
      .fn<() => Promise<string | null>>()
      .mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            resolveConfirm = resolve
          })
      )
      .mockResolvedValueOnce('claude')

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess,
      publish: (entry) => {
        published.push(entry)
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent)
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    // Nested 133;D arrives while confirmForegroundProcess is still in flight.
    expect(tracker.onCommandFinished()).toBe(true)
    expect(published).toEqual([])

    resolveConfirm('claude')
    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.settleMs)

    expect(published.at(-1)).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    })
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

  it('demotes inherited trust on reattach, confirms live Claude hooks, and cools down inconclusive hook rescans', async () => {
    let bindingKey: string | null = 'pty-1\0inc-1'
    let foreground: PaneForegroundAgentEntry | undefined = {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    }
    let pending = false
    let settled = false
    let nowMs = 1_000
    let confirmResult: string | null = 'claude'
    const confirmForegroundProcess = vi.fn(async () => confirmResult)

    const sampler = createVisibleForegroundSampler({
      getBindingKey: () => bindingKey,
      isVisible: () => true,
      isPending: () => pending,
      setPending: (value) => {
        pending = value
      },
      isSettled: () => settled,
      setSettled: (value) => {
        settled = value
      },
      getForeground: () => foreground,
      setForeground: (entry) => {
        foreground = entry
      },
      hasLiveHookAgentIcon: () => true,
      getHookAgent: () => 'claude',
      isLocalWindowsConpty: () => true,
      expectsLaunchAgent: () => false,
      onVisiblePtyBound: (expectsAgent) => tracker.onVisiblePtyBound(expectsAgent),
      now: () => nowMs
    })

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => confirmResult,
      confirmForegroundProcess,
      publish: (entry) => {
        foreground = entry
      },
      hasKnownAgentIdentity: () => true,
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: (outcome) => sampler.onSettled(outcome)
    })

    // First sample on a new reattach binding demotes stale trust and confirms live Claude despite live hook.
    sampler.sample()
    expect(foreground?.routingTrusted).toBeUndefined()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(foreground).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    })
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)

    // Subsequent samples on the same trusted binding do zero additional scans.
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)

    // New incarnation whose confirm never resolves (e.g. wsl.exe wrapper) enters cooldown instead of rescanning on every Enter.
    bindingKey = 'pty-1\0inc-2'
    confirmResult = 'wsl.exe'
    sampler.sample()
    await vi.advanceTimersByTimeAsync(
      VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )
    const callsAfterExhaustion = confirmForegroundProcess.mock.calls.length
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(callsAfterExhaustion)

    // After cooldown expires, sampling can confirm again.
    nowMs += HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS + 1
    confirmResult = 'claude'
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(foreground?.routingTrusted).toBe(true)
  })

  it('releases retained routingConfirmationPending when command-finished is unavailable', async () => {
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()
    const unavailable = vi.fn<() => void>()

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => null,
      confirmForegroundProcess: async () => null,
      publish: () => {},
      hasKnownAgentIdentity: () => true,
      onVisibleForegroundSettled: settled,
      onCommandFinishedUnavailable: unavailable
    })

    expect(tracker.onCommandFinished()).toBe(true)
    await vi.advanceTimersByTimeAsync(
      FOREGROUND_COMMAND_READS.settleMs +
        FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )

    expect(unavailable).toHaveBeenCalledTimes(1)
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
        isLocalWindowsConpty: true,
        inInconclusiveCooldown: true
      })
    ).toBe(true)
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
  })
})
