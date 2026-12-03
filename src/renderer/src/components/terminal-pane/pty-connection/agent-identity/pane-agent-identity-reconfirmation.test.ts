import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { isTerminalPaneLocalWindowsConpty } from '../../host-state/terminal-pane-local-windows-conpty'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../input/keyboard/terminal-ctrl-enter'
import { createIpcPtyTransport } from '../../pty-transport/ipc/pty-transport'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { installSleepingRecordAccess } from '../startup/sleeping-record-access'
import { installPaneAgentIdentity } from './pane-agent-identity'

const VISIBLE_PTY_SETTLE_MS = 350

function makeWindowsShellSettings(terminalWindowsShell: string): GlobalSettings {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only exercises terminalWindowsShell from GlobalSettings.
  return { terminalWindowsShell } as GlobalSettings
}

function makeTestSession(
  paneKey: string,
  overrides: {
    ptyId?: string
    localEffectiveShell?: string
  } = {}
): ConnectPanePtySession {
  const transport = overrides.localEffectiveShell
    ? createIpcPtyTransport({
        cwd: 'C:\\repo',
        localEffectiveShell: overrides.localEffectiveShell
      })
    : {
        getPtyId: () => overrides.ptyId ?? 'pty-1',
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
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    useAppStore.setState({
      paneForegroundAgentByPaneKey: {},
      tabsByWorktree: {},
      settings: null
    })
  })

  it('revokes Ctrl+Enter authority without Shift+Enter pending state when Claude gives way to Vim', async () => {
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
    installPaneAgentIdentity(session)

    session.requestKnownWindowsShiftEnterReconfirmation()
    const midConfirm = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(midConfirm?.routingTrusted).toBeUndefined()
    expect(midConfirm?.routingRevoked).toBe(true)
    expect(midConfirm?.routingConfirmationPending).toBeUndefined()
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      false
    )

    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS + 5_000)
    expect(confirmForegroundProcess).toHaveBeenCalled()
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

  it('preserves a running WSL pane classification when the global default Windows shell later changes', () => {
    const paneKey = 'tab-1:leaf-1'
    useAppStore.setState({
      tabsByWorktree: {},
      settings: makeWindowsShellSettings('wsl.exe')
    })

    const session = makeTestSession(paneKey, { localEffectiveShell: 'wsl.exe' })
    installPaneAgentIdentity(session)

    const runningTransport = {
      getPtyId: () => 'pty-wsl-1',
      getConnectionId: () => null,
      getLocalSessionMetadata: () => session.transport.getLocalSessionMetadata?.() ?? null
    }
    expect(session.isForegroundTrackingAllowed('pty-wsl-1')).toBe(false)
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
        transport: runningTransport
      })
    ).toBe(false)

    // Changing the global default to PowerShell must not flip an already-running WSL pane to native ConPTY.
    useAppStore.setState({ settings: makeWindowsShellSettings('powershell.exe') })
    expect(session.isForegroundTrackingAllowed('pty-wsl-1')).toBe(false)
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
        transport: runningTransport
      })
    ).toBe(false)
  })

  it('arms revalidation on a non-local-ConPTY Pi pane when registerEffectiveLaunchConfig runs before sample()', async () => {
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
      paneForegroundAgentByPaneKey: {
        [paneKey]: {
          agent: 'pi',
          agentEvidence: 'process-read',
          shellForeground: false,
          routingTrusted: true
        }
      }
    })

    const session = makeTestSession(paneKey)
    installSleepingRecordAccess(session)
    installPaneAgentIdentity(session)
    session.paneHasLiveHookAgentIcon = () => true

    // Even when isLocalWindowsConpty is false and a live hook is present, metadata demotion arms one revalidation.
    session.registerEffectiveLaunchConfig(undefined, { launchAgent: 'pi' })
    expect(
      useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingTrusted
    ).toBeUndefined()

    session.sampleVisiblePaneForegroundAgent()
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)
    expect(confirmForegroundProcess).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.routingTrusted).toBe(true)
  })
})
