import { describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  maskMobileDiagnosticRouteKind,
  MobileTerminalDiagnostics,
  shortenMobileTerminalDiagnosticId
} from '../session/mobile-terminal-diagnostics'
import { TerminalResumeState } from '../session/streaming/terminal-stream-resume'
import {
  recoverActiveTerminalAfterForeground,
  retryPendingTerminalForegroundRecovery,
  shouldRecoverTerminalOnAppStateChange,
  TerminalForegroundRecoveryCoordinator
} from './terminal-foreground-recovery'
import type { TerminalWebViewHandle } from './terminal-webview-contract'

function makeHandle(overrides: Partial<TerminalWebViewHandle> = {}): TerminalWebViewHandle {
  return {
    prepareForForegroundRecovery: vi.fn(),
    hasIntactBuffer: () => false,
    repaintSurface: vi.fn(),
    currentGeneration: () => 1,
    write: vi.fn(),
    init: vi.fn(() => 1),
    resize: vi.fn(),
    reflow: vi.fn(),
    clear: vi.fn(),
    scrollToBottom: vi.fn(),
    fitDimensions: () => ({ cols: 80, rows: 24 }),
    measuredCellBox: () => null,
    resetZoom: vi.fn(),
    cancelSelect: vi.fn(),
    doSelectAll: vi.fn(),
    awaitReady: async () => {},
    ...overrides
  }
}

describe('terminal foreground recovery coordinator & lifecycle invariants', () => {
  it('triggers foreground recovery on background/inactive -> active for both iOS and hosted web', () => {
    expect(shouldRecoverTerminalOnAppStateChange('background', 'active', 'ios')).toBe(true)
    expect(shouldRecoverTerminalOnAppStateChange('inactive', 'active', 'web')).toBe(true)
    expect(shouldRecoverTerminalOnAppStateChange('active', 'active', 'ios')).toBe(false)
    expect(shouldRecoverTerminalOnAppStateChange('active', 'background', 'web')).toBe(false)
  })

  it('repaints in-place without snapshot teardown when only WebGL pixels could be lost and in-process buffer + live stream are intact', () => {
    const repaintSurface = vi.fn()
    const handle = makeHandle({
      hasIntactBuffer: () => true,
      repaintSurface
    })
    const terminalRefs = { current: new Map([['pty-1', handle]]) }
    const terminalUnsubsRef = { current: new Map([['pty-1', () => {}]]) }
    const initializedHandlesRef = { current: new Set(['pty-1']) }
    const terminalResume = new TerminalResumeState()
    terminalResume.save('pty-1', { streamToken: 'tok-1', units: 50 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    const unsubscribeTerminal = vi.fn()
    const subscribeToTerminal = vi.fn()
    const scheduled: Array<() => void> = []

    const outcome = recoverActiveTerminalAfterForeground({
      activeHandleRef: { current: 'pty-1' },
      visibleTerminalHandlesRef: { current: ['pty-1'] },
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef: { current: 'connected' },
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: (fn) => scheduled.push(fn),
      routeScope: 'host-1\0wt-1',
      hostReplayEndSupported: true,
      coordinator
    })

    expect(outcome).toBe('repainted')
    expect(repaintSurface).toHaveBeenCalledTimes(1)
    expect(unsubscribeTerminal).not.toHaveBeenCalled()
    expect(subscribeToTerminal).not.toHaveBeenCalled()
    expect(scheduled).toHaveLength(0)
    expect(terminalResume.hasPosition('pty-1')).toBe(true)
    expect(coordinator.hasPendingIntents()).toBe(false)
  })

  it('survives socket drop between schedule and subscribe timer, retrying deterministically when connState reconnects', () => {
    const handle = makeHandle({ hasIntactBuffer: () => false })
    const terminalRefs = { current: new Map([['pty-1', handle]]) }
    const terminalUnsubsRef = { current: new Map([['pty-1', () => {}]]) }
    const initializedHandlesRef = { current: new Set(['pty-1']) }
    const terminalResume = new TerminalResumeState()
    terminalResume.save('pty-1', { streamToken: 'tok-stale', units: 12 })
    const connStateRef: { current: ConnectionState } = { current: 'connected' }
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    const unsubscribeTerminal = vi.fn((h: string) => {
      terminalUnsubsRef.current.delete(h)
      initializedHandlesRef.current.delete(h)
    })
    const subscribeToTerminal = vi.fn()
    const timers: Array<() => void> = []

    // 1. Foreground occurs while connected -> schedules subscribe after 120ms.
    const outcome = recoverActiveTerminalAfterForeground({
      activeHandleRef: { current: 'pty-1' },
      visibleTerminalHandlesRef: { current: ['pty-1'] },
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef,
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: (fn) => timers.push(fn),
      routeScope: 'host-1\0wt-1',
      hostReplayEndSupported: true,
      coordinator
    })

    expect(outcome).toBe('recovered')
    expect(unsubscribeTerminal).toHaveBeenCalledWith('pty-1')
    // Lost buffer invalidated stale cursor immediately.
    expect(terminalResume.hasPosition('pty-1')).toBe(false)
    expect(coordinator.getIntent('pty-1')?.bufferMode).toBe('full-snapshot')

    // 2. Socket drops BEFORE the 120ms scheduled callback fires!
    connStateRef.current = 'reconnecting'
    timers[0]!()
    expect(subscribeToTerminal).not.toHaveBeenCalled()
    // Intent MUST survive the dropped timer!
    expect(coordinator.hasPendingIntents('host-1\0wt-1')).toBe(true)

    // 3. Socket reconnects -> deterministic retry subscribes `pty-1` and keeps intent until document generation commits!
    connStateRef.current = 'connected'
    const retried = retryPendingTerminalForegroundRecovery({
      activeHandleRef: { current: 'pty-1' },
      visibleTerminalHandlesRef: { current: ['pty-1'] },
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef,
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: (fn) => timers.push(fn),
      routeScope: 'host-1\0wt-1',
      hostReplayEndSupported: true,
      coordinator
    })

    expect(retried).toBe(true)
    expect(subscribeToTerminal).toHaveBeenCalledTimes(1)
    expect(subscribeToTerminal).toHaveBeenCalledWith('pty-1')
    expect(coordinator.hasPendingIntents('host-1\0wt-1')).toBe(true)

    // 4. Bind stream & generation 1, then mid-recovery width-reflow resize binds generation 2; only generation 2 completes!
    coordinator.bindStream('pty-1', 1, 99)
    coordinator.bindDocumentGeneration('pty-1', 99, 1)
    coordinator.bindDocumentGeneration('pty-1', 99, 2)
    expect(coordinator.confirmSnapshotCommitted('pty-1', 99, 1)).toBe(false)
    expect(coordinator.hasPendingIntents('host-1\0wt-1')).toBe(true)
    expect(coordinator.confirmSnapshotCommitted('pty-1', 99, 2)).toBe(true)
    expect(coordinator.hasPendingIntents('host-1\0wt-1')).toBe(false)
  })

  it('uses replay mode when in-process buffer is intact and host supports replayEnd, but falls back to full-snapshot when host lacks replayEnd', () => {
    const intactHandle = makeHandle({ hasIntactBuffer: () => true })
    const terminalRefs = { current: new Map([['pty-1', intactHandle]]) }
    const terminalUnsubsRef = { current: new Map<string, () => void>() }
    const initializedHandlesRef = { current: new Set(['pty-1']) }
    const terminalResume = new TerminalResumeState()
    terminalResume.save('pty-1', { streamToken: 'tok-keep', units: 88 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    const timers: Array<() => void> = []
    const subscribeToTerminal = vi.fn()

    // Host supports replayEnd -> preserves cursor and arms 'replay' intent.
    recoverActiveTerminalAfterForeground({
      activeHandleRef: { current: 'pty-1' },
      visibleTerminalHandlesRef: { current: ['pty-1'] },
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef: { current: 'connected' },
      unsubscribeTerminal: vi.fn(),
      subscribeToTerminal,
      schedule: (fn) => timers.push(fn),
      routeScope: 'host-1\0wt-1',
      hostReplayEndSupported: true,
      coordinator
    })
    expect(coordinator.getIntent('pty-1')?.bufferMode).toBe('replay')
    expect(terminalResume.hasPosition('pty-1')).toBe(true)

    // Host lacks replayEnd -> forgets cursor and forces 'full-snapshot'.
    const legacyCoordinator = new TerminalForegroundRecoveryCoordinator()
    recoverActiveTerminalAfterForeground({
      activeHandleRef: { current: 'pty-1' },
      visibleTerminalHandlesRef: { current: ['pty-1'] },
      terminalRefs,
      terminalUnsubsRef,
      initializedHandlesRef,
      terminalResume,
      connStateRef: { current: 'connected' },
      unsubscribeTerminal: vi.fn(),
      subscribeToTerminal,
      schedule: (fn) => timers.push(fn),
      routeScope: 'host-1\0wt-1',
      hostReplayEndSupported: false,
      coordinator: legacyCoordinator
    })
    expect(legacyCoordinator.getIntent('pty-1')?.bufferMode).toBe('full-snapshot')
    expect(terminalResume.hasPosition('pty-1')).toBe(false)
  })

  it('cancels pending recovery intents cleanly on split pane close or route change and redacts diagnostic identifiers', () => {
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    const resume = new TerminalResumeState()
    coordinator.armIntent('pty-pane-a', 'host-1\0wt-1', 'full-snapshot')
    coordinator.armIntent('pty-pane-b', 'host-1\0wt-1', 'replay')
    resume.setCatchingUp('pty-pane-a', true)
    resume.setCatchingUp('pty-pane-b', true)

    // Pane A closes -> canceled cleanly, Pane B unaffected.
    expect(coordinator.cancelHandle('pty-pane-a', resume)).toBe(true)
    expect(resume.isCatchingUp('pty-pane-a')).toBe(false)
    expect(coordinator.hasPendingIntents('host-1\0wt-1')).toBe(true)

    // Route switches to wt-2 -> cancels remaining wt-1 intents.
    coordinator.syncRouteScope('host-1\0wt-2', resume)
    expect(coordinator.hasPendingIntents()).toBe(false)
    expect(resume.isCatchingUp('pty-pane-b')).toBe(false)

    // Privacy-safe redaction checks: never expose full handles, tokens, file paths, or query secrets.
    expect(shortenMobileTerminalDiagnosticId('terminal-secret-handle-12345678')).toBe('12345678')
    expect(
      maskMobileDiagnosticRouteKind(
        '/h/host-secret/files/preview/wt-1?absolutePath=/Users/alice/.ssh/id_rsa&grantId=secret-token'
      )
    ).toBe('files-preview')
    expect(maskMobileDiagnosticRouteKind('host-secret\0wt-secret')).toBe('session')

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const diagnostics = new MobileTerminalDiagnostics()
    diagnostics.foregroundRecovery({
      handle: 'terminal-secret-handle-12345678',
      routeScope:
        '/h/host-secret/files/preview/wt-1?absolutePath=/Users/alice/private.txt&grantId=tok-secret',
      connState: 'connected',
      bufferMode: 'full-snapshot',
      outcomeBefore: 'pending-commit',
      outcomeAfter: 'snapshot-committed',
      generation: 3
    })
    const loggedJson = JSON.stringify(spy.mock.calls)
    expect(loggedJson).not.toContain('terminal-secret-handle')
    expect(loggedJson).not.toContain('private.txt')
    expect(loggedJson).not.toContain('tok-secret')
    spy.mockRestore()
  })
})
