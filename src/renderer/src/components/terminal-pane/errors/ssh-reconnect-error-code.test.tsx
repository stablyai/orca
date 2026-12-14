// @vitest-environment happy-dom
import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { connectUnservedSshPaneTarget } from '../pty-connection/host-ownership/unserved-ssh-pane-connect'
import type { ConnectPanePtySession } from '../pty-connection/connect-pane-pty-session'
import type { TerminalPaneFoundation } from '../controller/use-terminal-pane-foundation'
import {
  appendPaneTerminalError,
  mapPaneTerminalErrors,
  terminalErrorForPane,
  type TerminalErrorsByPaneId
} from './terminal-error-accumulation'
import { stripSshReconnectOwnedErrorLines } from './terminal-error-display'
import { TerminalErrorToast } from './TerminalErrorToast'
import { useTerminalPaneErrorCallbacks } from './use-terminal-pane-error-callbacks'

describe('SSH connect failure typed error classification', () => {
  afterEach(async () => {
    cleanup()
    vi.unstubAllGlobals()
    await setRendererUiLanguage('en')
  })

  it('suppresses localized SSH connect failures when reconnect owns errors and strips stored ones later', () => {
    let errorsByPaneId: TerminalErrorsByPaneId = {}
    const setTerminalErrorsByPaneId = vi.fn(
      (
        next: TerminalErrorsByPaneId | ((current: TerminalErrorsByPaneId) => TerminalErrorsByPaneId)
      ) => {
        errorsByPaneId = typeof next === 'function' ? next(errorsByPaneId) : next
      }
    )
    const sshReconnectOwnsTerminalErrorsRef = { current: true }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: error callbacks read only these setters and refs.
    const foundation = {
      managerRef: { current: null },
      paneTransportsRef: { current: new Map() },
      setSessionStateSaveFailureMessage: vi.fn(),
      setTerminalError: vi.fn(),
      setTerminalErrorsByPaneId,
      sshReconnectOwnsTerminalErrorsRef
    } as unknown as TerminalPaneFoundation
    const { result } = renderHook(() => useTerminalPaneErrorCallbacks(foundation))

    result.current.onPtyErrorRef.current(1, 'SSH 連線失敗：timeout', {
      code: 'ssh-connect-failed'
    })
    expect(errorsByPaneId).toEqual({})

    sshReconnectOwnsTerminalErrorsRef.current = false
    result.current.onPtyErrorRef.current(1, 'SSH 連線失敗：timeout', {
      code: 'ssh-connect-failed'
    })
    expect(terminalErrorForPane(null, errorsByPaneId, 1)).toEqual({
      error: 'SSH 連線失敗：timeout',
      resourceLimit: false,
      sshReconnectOwned: true
    })

    const mixed = appendPaneTerminalError(errorsByPaneId, 1, 'Shell exited unexpectedly')
    const stripped = mapPaneTerminalErrors(mixed, stripSshReconnectOwnedErrorLines)
    expect(terminalErrorForPane(null, stripped, 1)).toEqual({
      error: 'Shell exited unexpectedly',
      resourceLimit: false,
      sshReconnectOwned: false
    })
  })

  it('renders localized SSH connect failures as ssh state without an issue link', async () => {
    await setRendererUiLanguage('zh-Hant')
    const { container } = render(
      <TooltipProvider>
        <TerminalErrorToast
          error="SSH 連線失敗：timeout"
          sshReconnectOwned
          paneOnClient={false}
          onDismiss={() => {}}
        />
      </TooltipProvider>
    )
    const toast = container.querySelector('[data-terminal-error-toast]')
    expect(toast?.getAttribute('data-terminal-error-kind')).toBe('ssh')
    expect(screen.getByText('終端機問題')).toBeTruthy()
    expect(screen.queryByText('提交議題')).toBeNull()
  })

  it('reports localized copy with the typed ssh-connect-failed code from connectUnservedSshPaneTarget', async () => {
    await setRendererUiLanguage('zh-Hant')
    vi.stubGlobal('api', {
      ssh: {
        needsPassphrasePrompt: vi.fn().mockResolvedValue(false),
        connect: vi
          .fn()
          .mockRejectedValue(
            new Error("Error invoking remote method 'ssh:connect': Error: timeout")
          )
      }
    })
    useAppStore.setState({
      sshTargetLabels: new Map([['ssh-target-1', 'Dev box']]),
      sshConnectionStates: new Map()
    })
    const reportError = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connectUnservedSshPaneTarget only reads disposed and calls reportError.
    const session = { disposed: false, reportError } as unknown as ConnectPanePtySession

    connectUnservedSshPaneTarget(session, 'ssh-target-1')
    await vi.waitFor(() =>
      expect(reportError).toHaveBeenCalledWith('SSH 連線失敗：timeout', {
        code: 'ssh-connect-failed'
      })
    )
  })
})
