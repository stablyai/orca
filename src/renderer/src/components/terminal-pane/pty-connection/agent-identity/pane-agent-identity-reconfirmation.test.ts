import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { FOREGROUND_COMMAND_READS } from '../../../../../../shared/terminal/pty/foreground/foreground-command-settle'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { isTerminalPaneLocalWindowsConpty } from '../../host-state/terminal-pane-local-windows-conpty'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../input/keyboard/terminal-ctrl-enter'
import {
  _resetLocalPtyEffectiveShellForTest,
  getRememberedLocalPtyEffectiveShell
} from '../../pty-transport/ipc/local-pty-effective-shell'
import { createIpcPtyTransport } from '../../pty-transport/ipc/pty-transport'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { installSleepingRecordAccess } from '../startup/sleeping-record-access'
import { installPaneAgentIdentity } from './pane-agent-identity'
import { installPaneAgentTitleLifecycle } from './pane-agent-title-lifecycle'

const VISIBLE_PTY_SETTLE_MS = 350
const FULL_CONFIRMATION_LADDER_MS =
  VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)

function makeWindowsShellSettings(terminalWindowsShell: string): GlobalSettings {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only exercises terminalWindowsShell from GlobalSettings.
  return { terminalWindowsShell } as GlobalSettings
}

function makeTestSession(
  paneKey: string,
  transportOverride?: ConnectPanePtySession['transport']
): ConnectPanePtySession {
  const transport = transportOverride ?? {
    getPtyId: () => 'pty-1',
    getConnectionId: () => null,
    getLocalSessionMetadata: () => ({ cwd: 'C:\\repo' })
  }
  const partialSession = {
    cacheKey: paneKey,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeConnectionId: null,
    remotePtyIncarnationId: null,
    deps: {
      worktreeId: 'wt1',
      tabId: 'tab-1',
      cwd: 'C:\\repo',
      isVisibleRef: { current: true }
    },
    pane: {
      id: 1,
      leafId: 'leaf-1',
      terminal: { parser: { registerOscHandler: () => ({ dispose: () => {} }) } }
    },
    transport
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every ConnectPanePtySession field read by installPaneAgentIdentity and installSleepingRecordAccess.
  return partialSession as unknown as ConnectPanePtySession
}

describe('installPaneAgentIdentity Windows ConPTY reconfirmation and WSL classification', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    _resetLocalPtyEffectiveShellForTest()
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    _resetLocalPtyEffectiveShellForTest()
    useAppStore.setState({
      paneForegroundAgentByPaneKey: {},
      tabsByWorktree: {},
      settings: null
    })
  })

  it('retains pending Ctrl+Enter authority during reconfirmation and revokes once Vim or an inconclusive read settles', async () => {
    let confirmedProcess: string | null = 'vim.exe'
    const confirmForegroundProcess = vi.fn(async () => confirmedProcess)
    vi.stubGlobal('window', {
      api: {
        pty: {
          getForegroundProcess: vi.fn(async () => confirmedProcess),
          confirmForegroundProcess
        }
      }
    })

    const paneKey = 'tab-1:leaf-1'
    useAppStore.setState({
      tabsByWorktree: {},
      settings: makeWindowsShellSettings('pwsh.exe'),
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'claude',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })

    const session = makeTestSession(paneKey)
    session.deps.onAgentExitedRef = { current: vi.fn() }
    session.deps.setCacheTimerStartedAt = vi.fn()
    session.clearSuppressedTitleSideEffects = vi.fn()
    session.clearCommandInferredPaneAgent = vi.fn()
    session.clearTitleOnlyInterruptTimer = vi.fn()
    installPaneAgentIdentity(session)
    installPaneAgentTitleLifecycle(session)

    session.requestKnownWindowsShiftEnterReconfirmation()
    const midConfirm = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(midConfirm?.routingTrusted).toBeUndefined()
    expect(midConfirm?.routingRevoked).toBe(true)
    expect(midConfirm?.routingConfirmationPending).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      true
    )

    // Title-observed agent exit immediately drops pending Ctrl+Enter authority without waiting for the ladder.
    session.onAgentExited()
    const afterExitMidConfirm = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(afterExitMidConfirm?.routingConfirmationPending).toBeUndefined()
    expect(afterExitMidConfirm?.routingRevoked).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, 'pwsh')).toBe(false)

    // Direct exit from a trusted Claude pane also drops Ctrl+Enter authority immediately.
    useAppStore.setState({
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'claude',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })
    session.onAgentExited()
    const afterDirectExit = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(afterDirectExit?.routingConfirmationPending).toBeUndefined()
    expect(afterDirectExit?.routingRevoked).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, 'pwsh')).toBe(false)

    // Refocus reconfirmation retains pending authority until vim.exe settles.
    useAppStore.setState({
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'claude',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })
    session.requestKnownWindowsShiftEnterReconfirmation()
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      true
    )

    await vi.advanceTimersByTimeAsync(FULL_CONFIRMATION_LADDER_MS)
    expect(confirmForegroundProcess).toHaveBeenCalled()
    const afterVim = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(afterVim?.routingConfirmationPending).toBeUndefined()
    expect(afterVim?.routingRevoked).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      false
    )

    // An inconclusive confirmation read also releases pending Ctrl+Enter authority once settled.
    useAppStore.setState({
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'claude',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })
    confirmedProcess = null
    session.requestKnownWindowsShiftEnterReconfirmation()
    expect(
      useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingConfirmationPending
    ).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      true
    )
    await vi.advanceTimersByTimeAsync(FULL_CONFIRMATION_LADDER_MS)
    const afterInconclusive = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(afterInconclusive?.routingConfirmationPending).toBeUndefined()
    expect(afterInconclusive?.routingRevoked).toBe(true)
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      false
    )

    useAppStore.setState({ settings: makeWindowsShellSettings('wsl.exe') })
    expect(session.isForegroundTrackingAllowed('pty-1')).toBe(false)

    useAppStore.setState({
      settings: makeWindowsShellSettings('pwsh.exe'),
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'pi',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })
    confirmedProcess = 'pi'
    session.requestKnownWindowsShiftEnterReconfirmation()
    expect(
      useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingConfirmationPending
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingTrusted).toBe(true)
  })

  it('preserves running WSL and native shell classification across default-shell edits, attach, and reattach', async () => {
    const spawn = vi
      .fn()
      .mockResolvedValueOnce({ id: 'pty-wsl-1', wslDistro: 'Ubuntu' })
      .mockResolvedValueOnce({ id: 'pty-native-1', isReattach: true, wslDistro: null })
    const exitHook: { listener: ((payload: { id: string; code: number }) => void) | null } = {
      listener: null
    }
    vi.stubGlobal('window', {
      api: {
        pty: {
          spawn,
          resize: vi.fn(),
          onData: vi.fn(() => () => {}),
          onReplay: vi.fn(() => () => {}),
          onExit: vi.fn((cb: (payload: { id: string; code: number }) => void) => {
            exitHook.listener = cb
            return () => {}
          })
        }
      }
    })

    const paneKey = 'tab-1:leaf-1'
    useAppStore.setState({
      tabsByWorktree: {},
      settings: makeWindowsShellSettings('wsl.exe')
    })

    // 1. Connect a WSL PTY, then change global default to PowerShell and replace transport via attach().
    const initialWslTransport = createIpcPtyTransport({
      cwd: 'C:\\repo',
      localEffectiveShell: 'wsl.exe'
    })
    await initialWslTransport.connect({ url: '', callbacks: {} })
    useAppStore.setState({ settings: makeWindowsShellSettings('powershell.exe') })

    const replacementAttachTransport = createIpcPtyTransport({
      cwd: 'C:\\repo',
      localEffectiveShell: 'powershell.exe'
    })
    replacementAttachTransport.attach({ existingPtyId: 'pty-wsl-1', callbacks: {} })
    const attachSession = makeTestSession(paneKey, replacementAttachTransport)
    installPaneAgentIdentity(attachSession)

    expect(attachSession.isForegroundTrackingAllowed('pty-wsl-1')).toBe(false)
    expect(
      isTerminalPaneLocalWindowsConpty({
        isWindows: true,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        state: useAppStore.getState(),
        worktreeId: 'wt1',
        tabId: 'tab-1',
        paneId: 1,
        paneCwd: new Map(),
        fallbackCwd: 'C:\\repo',
        transport: replacementAttachTransport
      })
    ).toBe(false)

    // 2. Reverse direction: global default is WSL, but host reattach proves explicit native wslDistro: null.
    useAppStore.setState({ settings: makeWindowsShellSettings('wsl.exe') })
    const reattachNativeTransport = createIpcPtyTransport({
      cwd: 'C:\\repo',
      localEffectiveShell: 'wsl.exe'
    })
    await reattachNativeTransport.connect({ url: '', sessionId: 'pty-native-1', callbacks: {} })
    const nativeSession = makeTestSession(paneKey, reattachNativeTransport)
    installPaneAgentIdentity(nativeSession)

    expect(nativeSession.isForegroundTrackingAllowed('pty-native-1')).toBe(true)
    expect(
      isTerminalPaneLocalWindowsConpty({
        isWindows: true,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        state: useAppStore.getState(),
        worktreeId: 'wt1',
        tabId: 'tab-1',
        paneId: 1,
        paneCwd: new Map(),
        fallbackCwd: 'C:\\repo',
        transport: reattachNativeTransport
      })
    ).toBe(true)

    // 3. Detached PTY exit clears its cached effective shell even after detach({ preserveExitObserver: false }).
    replacementAttachTransport.detach?.({ preserveExitObserver: false })
    expect(getRememberedLocalPtyEffectiveShell('pty-wsl-1')).toBe('wsl.exe')
    expect(exitHook.listener).not.toBeNull()
    exitHook.listener?.({ id: 'pty-wsl-1', code: 0 })
    expect(getRememberedLocalPtyEffectiveShell('pty-wsl-1')).toBeUndefined()
  })

  it('confirms a cold/demoted non-local-ConPTY Pi pane after registerEffectiveLaunchConfig with a live Pi hook', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })
    const confirmForegroundProcess = vi.fn(async () => 'pi')
    vi.stubGlobal('window', {
      api: {
        pty: {
          getForegroundProcess: vi.fn(async () => 'pi'),
          confirmForegroundProcess
        }
      }
    })

    const paneKey = 'tab-1:leaf-1'
    useAppStore.setState({
      tabsByWorktree: {},
      settings: makeWindowsShellSettings('pwsh.exe'),
      paneForegroundAgentByPaneKey: {}
    })

    const session = makeTestSession(paneKey)
    installSleepingRecordAccess(session)
    installPaneAgentIdentity(session)
    useAppStore.getState().setAgentStatus(paneKey, {
      agentType: 'pi',
      state: 'working',
      prompt: ''
    })

    session.registerEffectiveLaunchConfig(undefined, { launchAgent: 'pi' })
    session.sampleVisiblePaneForegroundAgent()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingTrusted).toBe(true)
  })
})
