// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import * as rpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { ClaudeSubagentNavigationSetting } from './AgentsPane'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import * as activeTerminal from '@/lib/agent-session/messaging/terminal/active-agent-note-target'
import { useAppStore } from '@/store/index'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'

const initialStore = useAppStore.getState()

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(initialStore, true)
})

describe('ClaudeSubagentNavigationSetting', () => {
  it('renders v4 copy, (?) help button, and nested policy card when org policy blocks plugins', async () => {
    vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue({ blocked: true })
    const updateSettings = vi.fn()

    render(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={updateSettings}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('Claude CLI subagent navigation')).toBeTruthy()
    expect(
      screen.getByText(
        'Click a Claude CLI subagent in the sidebar to open it in its terminal. Uses a small Orca plugin in Claude CLI terminals only. Turn off to stop loading it.'
      )
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'About the Claude plugin' })).toBeTruthy()

    await waitFor(() => {
      expect(screen.getByText('Skipped automatically.')).toBeTruthy()
    })

    // Toggle stays interactive even when policy-blocked.
    const toggle = screen.getByRole('switch', { name: 'Claude CLI subagent navigation' })
    fireEvent.click(toggle)
    expect(updateSettings).toHaveBeenCalledWith({ claudeSubagentNavigationEnabled: false })
  })

  it('hides nested policy card when allowed or when host RPC fails', async () => {
    vi.spyOn(rpc, 'callRuntimeRpc').mockRejectedValue(new Error('unknown method'))

    render(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={vi.fn()}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(rpc.callRuntimeRpc).toHaveBeenCalled()
    })
    expect(screen.queryByText('Skipped automatically.')).toBeNull()
  })

  it('resets policyBlocked immediately on host switch and skips RPC when host is unavailable', async () => {
    let resolveSecond!: (value: { blocked: boolean }) => void
    const callSpy = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce({ blocked: true })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          })
      )

    const { rerender } = render(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={vi.fn()}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(screen.getByText('Skipped automatically.')).toBeTruthy()
    })
    expect(callSpy).toHaveBeenCalledTimes(1)

    // Rerendering with a fresh object for the same local host should not refire the RPC.
    rerender(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={vi.fn()}
          hostScope={{ target: { kind: 'local' }, available: true }}
        />
      </TooltipProvider>
    )
    expect(callSpy).toHaveBeenCalledTimes(1)

    // Switching to an unavailable host resets the card and skips RPC.
    rerender(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={vi.fn()}
          hostScope={{
            target: { kind: 'environment', environmentId: 'env-offline' },
            available: false
          }}
        />
      </TooltipProvider>
    )
    expect(screen.queryByText('Skipped automatically.')).toBeNull()
    expect(callSpy).toHaveBeenCalledTimes(1)

    // Switching to an available remote host starts cleared while pending.
    rerender(
      <TooltipProvider>
        <ClaudeSubagentNavigationSetting
          settings={createGlobalSettingsFixture({ claudeSubagentNavigationEnabled: true })}
          updateSettings={vi.fn()}
          hostScope={{
            target: { kind: 'environment', environmentId: 'env-online' },
            available: true
          }}
        />
      </TooltipProvider>
    )
    expect(callSpy).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Skipped automatically.')).toBeNull()
    resolveSecond({ blocked: false })
  })
})

describe('viewClaudeAgentFromRow policy toast', () => {
  it('shows the organization policy toast when viewClaudeAgent returns policy-blocked', async () => {
    const leafId = '11111111-1111-4111-8111-111111111111'
    const paneKey = `tab-1:${leafId}`
    const worktreeId = 'wt-1'
    const statusRow = {
      paneKey,
      agentType: 'claude' as const,
      status: 'running' as const,
      providerSession: { id: 'sess-1' }
    }
    const mockedState = {
      ...initialStore,
      agentStatusByPaneKey: new Map([[paneKey, statusRow]]),
      terminalLayoutsByTabId: { 'tab-1': { ptyIdsByLeafId: { [leafId]: 'pty-1' } } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the store slices read by viewClaudeAgentFromRow.
    const typedMockState = mockedState as unknown as ReturnType<typeof useAppStore.getState>
    vi.spyOn(useAppStore, 'getState').mockReturnValue(typedMockState)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the terminal handle read by viewClaudeAgentFromRow.
    const mockedTerminal = { handle: 'term-1' } as unknown as Awaited<
      ReturnType<typeof activeTerminal.findActiveRuntimeTerminal>
    >
    vi.spyOn(activeTerminal, 'findActiveRuntimeTerminal').mockResolvedValue(mockedTerminal)
    vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue({
      view: { status: 'unsupported', reason: 'policy-blocked' }
    })
    const infoSpy = vi.spyOn(toast, 'info').mockImplementation(() => '')

    const rawRow = {
      paneKey,
      rowSource: 'subagent' as const,
      entry: statusRow,
      childRow: { id: 'sub-1', providerId: 'sub-1', agentType: 'claude' as const },
      tab: { worktreeId }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the DashboardAgentRow fields read by viewClaudeAgentFromRow.
    const row = rawRow as unknown as DashboardAgentRow

    await viewClaudeAgentFromRow(row)

    expect(infoSpy).toHaveBeenCalledWith(
      'Your organization’s Claude policy blocks plugins, so Orca can’t open subagents from the sidebar.'
    )
  })
})
