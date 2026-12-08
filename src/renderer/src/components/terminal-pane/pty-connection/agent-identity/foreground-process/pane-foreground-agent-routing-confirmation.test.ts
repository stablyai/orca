import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { FOREGROUND_COMMAND_READS } from '../../../../../../../shared/terminal/pty/foreground/foreground-command-settle'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../../input/keyboard/terminal-ctrl-enter'
import {
  agentUsesWindowsConptyCsiURouting,
  createVisibleForegroundSampler
} from '../windows-conpty-routing-policy'
import { createPaneForegroundAgentTracker } from './pane-foreground-agent-tracker'

const VISIBLE_PTY_SETTLE_MS = 350

describe('Windows ConPTY CSI-u foreground routing confirmation tracker', () => {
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

  it('vetoes stale explicit agent titles when fresh confirmation proves a shell immediately or on retries', async () => {
    for (const mode of ['visible-immediate', 'visible-retry', 'command-retry'] as const) {
      let published: PaneForegroundAgentEntry | undefined
      const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()
      const confirmForegroundProcess = vi.fn<() => Promise<string | null>>()
      if (mode === 'visible-retry') {
        confirmForegroundProcess.mockResolvedValueOnce(null).mockResolvedValue('pwsh.exe')
      } else {
        confirmForegroundProcess.mockResolvedValue('pwsh.exe')
      }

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

      if (mode === 'command-retry') {
        tracker.onCommandStarted(null)
        await vi.advanceTimersByTimeAsync(
          FOREGROUND_COMMAND_READS.settleMs +
            FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
        )
      } else {
        tracker.onVisiblePtyBound(false)
        await vi.advanceTimersByTimeAsync(
          VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
        )
        expect(settled).toHaveBeenCalledWith('inconclusive')
      }

      expect(published).toEqual({
        agent: null,
        routingRevoked: true,
        shellForeground: false
      })
      expect(
        hasCtrlEnterCsiUAuthorityForPane(
          { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
          'tab:leaf',
          '✳ Claude Code'
        )
      ).toBe(false)
    }
  })

  it('preserves confirmation across repeated nested 133;D markers and transient null finish reads', async () => {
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
      .mockResolvedValueOnce(null)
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

    // Two nested 133;D markers land before confirmation finishes; neither may latch shellForeground.
    expect(tracker.onCommandFinished()).toBe(true)
    expect(tracker.onCommandFinished()).toBe(true)
    expect(published).toEqual([])

    resolveConfirm('claude')
    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.settleMs)
    expect(published).toEqual([])

    // The transient null on the replacement command-finished read retries and confirms live Claude.
    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.retryDelaysMs[0])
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

  it('vetoes stale Claude titles when fresh reattach confirmations identify a concrete non-consumer like Vim', async () => {
    let foreground: PaneForegroundAgentEntry | undefined = {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    }
    let pending = false
    let settledFlag = false
    const confirmForegroundProcess = vi.fn(async () => 'vim.exe')

    const sampler = createVisibleForegroundSampler({
      getBindingKey: () => 'pty-1\0inc-2',
      isVisible: () => true,
      isPending: () => pending,
      setPending: (value) => {
        pending = value
      },
      isSettled: () => settledFlag,
      setSettled: (value) => {
        settledFlag = value
      },
      getForeground: () => foreground,
      setForeground: (entry) => {
        foreground = entry
      },
      hasLiveHookAgentIcon: () => false,
      getHookAgent: () => null,
      isLocalWindowsConpty: () => true,
      expectsLaunchAgent: () => false,
      onVisiblePtyBound: (expectsAgent) => tracker.onVisiblePtyBound(expectsAgent)
    })

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'vim.exe',
      confirmForegroundProcess,
      publish: (entry) => {
        foreground = entry
      },
      getPublishedEntry: () => foreground,
      hasKnownAgentIdentity: () => Boolean(foreground?.agent),
      onVisibleForegroundSettled: (outcome) => sampler.onSettled(outcome)
    })

    sampler.sample()
    await vi.advanceTimersByTimeAsync(
      VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )

    expect(confirmForegroundProcess).toHaveBeenCalledTimes(
      1 + FOREGROUND_COMMAND_READS.retryDelaysMs.length
    )
    expect(foreground).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': foreground } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)
  })

  it('keeps the concrete non-consumer Vim veto when OSC 133;D supersedes a visible reattach check', async () => {
    let foreground: PaneForegroundAgentEntry | undefined = {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false,
      routingTrusted: true
    }
    let pending = false
    let settledFlag = false

    const sampler = createVisibleForegroundSampler({
      getBindingKey: () => 'pty-1\0inc-2',
      isVisible: () => true,
      isPending: () => pending,
      setPending: (value) => {
        pending = value
      },
      isSettled: () => settledFlag,
      setSettled: (value) => {
        settledFlag = value
      },
      getForeground: () => foreground,
      setForeground: (entry) => {
        foreground = entry
      },
      hasLiveHookAgentIcon: () => false,
      getHookAgent: () => null,
      isLocalWindowsConpty: () => true,
      expectsLaunchAgent: () => false,
      onVisiblePtyBound: (expectsAgent) => tracker.onVisiblePtyBound(expectsAgent)
    })

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'vim.exe',
      confirmForegroundProcess: async () => 'vim.exe',
      publish: (entry) => {
        foreground = entry
      },
      getPublishedEntry: () => foreground,
      hasKnownAgentIdentity: () => Boolean(foreground?.agent),
      onVisibleForegroundSettled: (outcome) => sampler.onSettled(outcome)
    })

    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    // OSC 133;D interrupts before the visible retry finishes; its Vim confirmation must still veto stale titles.
    expect(tracker.onCommandFinished()).toBe(true)
    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.settleMs)

    expect(foreground).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': foreground } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)
  })

  it('vetoes stale Claude titles when an unseeded command confirmation proves Vim or nested 133;D returns Vim', async () => {
    // 1. Unseeded command sees cached Claude, then all fresh confirmations report Vim.
    let commandPublished: PaneForegroundAgentEntry | undefined
    const commandTracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: async () => 'vim.exe',
      publish: (entry) => {
        commandPublished = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent)
    })

    commandTracker.onCommandStarted(null)
    await vi.advanceTimersByTimeAsync(
      FOREGROUND_COMMAND_READS.settleMs +
        FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )
    expect(commandPublished).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': commandPublished } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)

    // 1b. Last-retry discovery (node.exe, node.exe, claude -> fresh vim.exe) must revoke instead of republishing Claude.
    let lastRetryPublished: PaneForegroundAgentEntry | undefined
    const readForegroundProcess = vi.fn<() => Promise<string | null>>()
    for (let i = 0; i < FOREGROUND_COMMAND_READS.retryDelaysMs.length; i += 1) {
      readForegroundProcess.mockResolvedValueOnce('node.exe')
    }
    readForegroundProcess.mockResolvedValueOnce('claude')
    const lastRetryTracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess,
      confirmForegroundProcess: async () => 'vim.exe',
      publish: (entry) => {
        lastRetryPublished = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent)
    })

    lastRetryTracker.onCommandStarted(null)
    await vi.advanceTimersByTimeAsync(
      FOREGROUND_COMMAND_READS.settleMs +
        FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )
    expect(lastRetryPublished).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': lastRetryPublished } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)

    // 2. Cold pane with unseeded Claude confirmation interrupted by nested 133;D returning Vim must not fake shell exit.
    let resolveConfirm: (value: string | null) => void = () => {}
    let coldPublished: PaneForegroundAgentEntry | undefined
    const confirmedShell = vi.fn()
    const coldTracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: vi
        .fn<() => Promise<string | null>>()
        .mockImplementationOnce(
          () =>
            new Promise<string | null>((resolve) => {
              resolveConfirm = resolve
            })
        )
        .mockResolvedValueOnce('vim.exe'),
      publish: (entry) => {
        coldPublished = entry
      },
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onConfirmedShellForeground: confirmedShell
    })

    coldTracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(coldTracker.onCommandFinished()).toBe(true)
    resolveConfirm('claude')
    await vi.advanceTimersByTimeAsync(FOREGROUND_COMMAND_READS.settleMs)

    expect(confirmedShell).not.toHaveBeenCalled()
    expect(coldPublished).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': coldPublished } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)
  })

  it('releases retained routingConfirmationPending while preserving routingRevoked when command-finished is unavailable', async () => {
    let foreground: PaneForegroundAgentEntry | undefined = {
      agent: 'pi',
      agentEvidence: 'process-read',
      routingRevoked: true,
      routingConfirmationPending: true,
      shellForeground: false
    }
    let pending = true
    let settledFlag = false
    const unavailable = vi.fn<() => void>()

    const sampler = createVisibleForegroundSampler({
      getBindingKey: () => 'pty-1\0',
      isVisible: () => true,
      isPending: () => pending,
      setPending: (value) => {
        pending = value
      },
      isSettled: () => settledFlag,
      setSettled: (value) => {
        settledFlag = value
      },
      getForeground: () => foreground,
      setForeground: (entry) => {
        foreground = entry
      },
      hasLiveHookAgentIcon: () => false,
      getHookAgent: () => null,
      isLocalWindowsConpty: () => true,
      expectsLaunchAgent: () => false,
      onVisiblePtyBound: () => false
    })

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'pty-1',
      isTrackablePtyId: () => true,
      readForegroundProcess: async () => null,
      confirmForegroundProcess: async () => null,
      publish: (entry) => {
        foreground = entry
      },
      getPublishedEntry: () => foreground,
      hasKnownAgentIdentity: () => true,
      onVisibleForegroundSettled: (outcome) => sampler.onSettled(outcome),
      onCommandFinishedUnavailable: unavailable
    })

    expect(tracker.onCommandFinished()).toBe(true)
    await vi.advanceTimersByTimeAsync(
      FOREGROUND_COMMAND_READS.settleMs +
        FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )

    expect(unavailable).toHaveBeenCalledTimes(1)
    expect(foreground?.routingConfirmationPending).toBeUndefined()
    expect(foreground?.routingRevoked).toBe(true)
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': foreground } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)
  })
})
