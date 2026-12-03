import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../input/keyboard/terminal-ctrl-enter'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { installPaneAgentIdentity } from './pane-agent-identity'

const VISIBLE_PTY_SETTLE_MS = 350

function makeWindowsShellSettings(terminalWindowsShell: string): GlobalSettings {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only exercises terminalWindowsShell from GlobalSettings.
  return { terminalWindowsShell } as GlobalSettings
}

function makeTestSession(paneKey: string): ConnectPanePtySession {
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
    pane: { terminal: { parser: { registerOscHandler: () => ({ dispose: () => {} }) } } },
    transport: {
      getPtyId: () => 'pty-1',
      getLocalSessionMetadata: () => ({ cwd: 'C:\\repo' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every ConnectPanePtySession field read by installPaneAgentIdentity.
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

    // Focus/exit boundary revokes Claude immediately without granting pending Shift+Enter authority.
    session.requestKnownWindowsShiftEnterReconfirmation()
    const midConfirm = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]
    expect(midConfirm?.routingTrusted).toBeUndefined()
    expect(midConfirm?.routingRevoked).toBe(true)
    expect(midConfirm?.routingConfirmationPending).toBeUndefined()
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      false
    )

    // Confirming Vim keeps Ctrl+Enter authority revoked.
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS + 5_000)
    expect(confirmForegroundProcess).toHaveBeenCalled()
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), paneKey, '✳ Claude Code')).toBe(
      false
    )

    // Global default WSL classifies a live local session without tab override as non-native ConPTY.
    useAppStore.setState({ settings: makeWindowsShellSettings('wsl.exe') })
    expect(session.isForegroundTrackingAllowed('pty-1')).toBe(false)

    // Pi retains routingConfirmationPending while its reconfirmation read is in flight.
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
})
