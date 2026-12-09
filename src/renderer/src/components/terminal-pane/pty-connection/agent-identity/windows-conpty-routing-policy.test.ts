import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { FOREGROUND_COMMAND_READS } from '../../../../../../shared/terminal/pty/foreground/foreground-command-settle'
import { isTerminalPaneLocalWindowsConpty } from '../../host-state/terminal-pane-local-windows-conpty'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../input/keyboard/terminal-ctrl-enter'
import { resolveWindowsShiftEnterEncodingForPane } from '../../input/keyboard/terminal-windows-shift-enter'
import { createPaneForegroundAgentTracker } from './foreground-process/pane-foreground-agent-tracker'
import {
  agentUsesWindowsConptyCsiURouting,
  createVisibleForegroundSampler,
  demoteInheritedForegroundEntry,
  HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS,
  shouldSkipVisibleForegroundSamplingForLiveHook
} from './windows-conpty-routing-policy'

const VISIBLE_PTY_SETTLE_MS = 350

describe('Windows ConPTY routing policy and visible foreground sampler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('confirms remote Windows Pi from cold/demoted state despite a live hook and recovers after reattach or focus outages', async () => {
    const bindingKey: string | null = 'remote-pty-1\0inc-2'
    const state: { foreground: PaneForegroundAgentEntry | undefined } = {
      foreground: undefined
    }
    let pending = false
    let settled = false
    let nowMs = 1_000
    let remoteAvailable = false
    let epoch = 0
    const readRemote = vi.fn(async () => {
      if (!remoteAvailable) {
        return {
          foregroundProcess: null,
          hasChildProcesses: false as const,
          verdict: 'unverifiable' as const,
          reason: 'timeout'
        }
      }
      epoch += 1
      return {
        foregroundProcess: 'pi',
        hasChildProcesses: true,
        foregroundProcessEvidence: {
          verdict: 'live' as const,
          processName: 'pi',
          ptyId: 'remote-pty-1',
          ptyIncarnationId: 'inc-2',
          authorityGeneration: 'gen-1',
          observationEpoch: epoch,
          capturedAgeMs: 10,
          fence: {
            platform: 'windows' as const,
            rootProcessId: 100,
            rootCreationTime: '2026-01-01T00:00:00Z',
            sessionId: 'sess-1'
          }
        }
      }
    })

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
      getForeground: () => state.foreground,
      setForeground: (entry) => {
        state.foreground = entry
      },
      hasLiveHookAgentIcon: () => true,
      getHookAgent: () => 'pi',
      isLocalWindowsConpty: () => false,
      expectsLaunchAgent: () => false,
      onVisiblePtyBound: (expectsAgent) => tracker.onVisiblePtyBound(expectsAgent),
      now: () => nowMs
    })

    const tracker = createPaneForegroundAgentTracker({
      getPtyId: () => 'remote-pty-1',
      isTrackablePtyId: () => true,
      isRemotePtyId: () => true,
      getExpectedIncarnationId: () => 'inc-2',
      readForegroundProcess: readRemote,
      confirmForegroundProcess: readRemote,
      publish: (entry) => {
        state.foreground = entry
      },
      hasKnownAgentIdentity: () => true,
      onVisibleForegroundSettled: (outcome) => sampler.onSettled(outcome)
    })

    // Cold reattach (no prior foreground entry) with a live Pi hook still schedules inspection and hits outage cooldown.
    sampler.sample()
    await vi.advanceTimersByTimeAsync(
      VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )
    const callsAfterOutage = readRemote.mock.calls.length
    expect(callsAfterOutage).toBe(1 + FOREGROUND_COMMAND_READS.retryDelaysMs.length)
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(readRemote).toHaveBeenCalledTimes(callsAfterOutage)

    // Once cooldown expires and connectivity returns, remote Pi recovers and restores CSI-u.
    nowMs += HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS + 1
    remoteAvailable = true
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    expect(readRemote).toHaveBeenCalledTimes(callsAfterOutage + 1)
    expect(state.foreground?.routingTrusted).toBe(true)
    expect(
      resolveWindowsShiftEnterEncodingForPane(
        {
          paneForegroundAgentByPaneKey: { 'tab:leaf': state.foreground },
          agentLaunchConfigByPaneKey: {}
        },
        'tab:leaf'
      )
    ).toBe('csi-u')

    // A later focus-triggered revocation that hits an outage also recovers once the cooldown expires.
    state.foreground = {
      agent: 'pi',
      agentEvidence: 'process-read',
      routingRevoked: true,
      shellForeground: false
    }
    settled = false
    remoteAvailable = false
    sampler.sample(true)
    await vi.advanceTimersByTimeAsync(
      VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
    )
    const callsAfterFocusOutage = readRemote.mock.calls.length
    nowMs += HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS + 1
    remoteAvailable = true
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(readRemote).toHaveBeenCalledTimes(callsAfterFocusOutage + 1)
    expect(state.foreground?.routingTrusted).toBe(true)
  })

  it('preserves explicit routing revocation and prior shell veto across binding demotion', () => {
    const fromShell = demoteInheritedForegroundEntry({
      agent: null,
      shellForeground: true
    })
    expect(fromShell).toEqual({
      agent: null,
      routingRevoked: true,
      shellForeground: false
    })
    expect(
      hasCtrlEnterCsiUAuthorityForPane(
        { paneForegroundAgentByPaneKey: { 'tab:leaf': fromShell ?? undefined } },
        'tab:leaf',
        '✳ Claude Code'
      )
    ).toBe(false)

    const fromPendingRevoked = demoteInheritedForegroundEntry({
      agent: 'claude',
      agentEvidence: 'process-read',
      routingRevoked: true,
      routingConfirmationPending: true,
      shellForeground: false
    })
    expect(fromPendingRevoked).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      routingRevoked: true,
      shellForeground: false
    })
  })

  it('demotes inherited trust on reattach, cools down inconclusive hook rescans, and ignores stale-binding cooldowns', async () => {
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

    sampler.sample()
    expect(foreground?.routingTrusted).toBeUndefined()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(foreground?.routingTrusted).toBe(true)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)

    // Subsequent samples on the same trusted binding do zero additional scans.
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)

    // New incarnation whose confirm never resolves enters 30s cooldown instead of polling on every event.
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

    // Stale inconclusive settle after a rebind must not put the new binding into cooldown.
    bindingKey = 'pty-2\0inc-1'
    sampler.onSettled('inconclusive')
    confirmResult = 'claude'
    sampler.sample()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(foreground?.routingTrusted).toBe(true)

    // After cooldown expires on the same binding, sampling confirms again.
    nowMs += HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS + 1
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
  })

  it('classifies a local Windows pane with global WSL shell and no tab override as non-native ConPTY', () => {
    const baseState = {
      repos: [],
      worktreesByRepo: {},
      projectGroups: [],
      folderWorkspaces: [],
      runtimeEnvironments: [],
      tabsByWorktree: { wt1: [{ id: 'tab1' }] },
      settings: { terminalWindowsShell: 'wsl.exe' }
    }
    const localTransport = {
      getPtyId: () => 'pty-1',
      getConnectionId: () => null,
      getLocalSessionMetadata: () => ({ cwd: 'C:\\repo' })
    }

    expect(
      isTerminalPaneLocalWindowsConpty({
        isWindows: true,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        state: baseState,
        worktreeId: 'wt1',
        tabId: 'tab1',
        paneId: 1,
        paneCwd: new Map(),
        fallbackCwd: 'C:\\repo',
        transport: localTransport
      })
    ).toBe(false)

    // Explicit per-tab native shell override still classifies as native Windows ConPTY.
    expect(
      isTerminalPaneLocalWindowsConpty({
        isWindows: true,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        state: {
          ...baseState,
          tabsByWorktree: { wt1: [{ id: 'tab1', shellOverride: 'pwsh.exe' }] }
        },
        worktreeId: 'wt1',
        tabId: 'tab1',
        paneId: 1,
        paneCwd: new Map(),
        fallbackCwd: 'C:\\repo',
        transport: {
          ...localTransport,
          getLocalSessionMetadata: () => ({ cwd: 'C:\\repo', shellOverride: 'pwsh.exe' })
        }
      })
    ).toBe(true)
    expect(LOCAL_EXECUTION_HOST_ID).toBe('local')
  })
})
