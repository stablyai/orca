import { expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { PANE } from '../../agent-hooks/server/testing/server.test-fixtures'
import { createClaudeHookGate } from '../../runtime/terminal/recovery/terminal-usage-limit-gate.test-fixture'

it('carries the registered failure to the main-owned window for only that turn', async () => {
  const gate = await createClaudeHookGate()
  const runtime = {
    parts: {
      window: { windowOwnership: { hasNonMainOwners: () => false } },
      records: { ptyOfStatusPane: () => null },
      catalog: { resolveWorkspaceIdentity: () => null },
      agents: {
        getAgentStatusOrchestrationContextForPaneKey: () => undefined,
        getAgentStatusTerminalHandleForPaneKey: () => undefined
      },
      usageLimits: { terminalUsageLimit: gate.trigger },
      launches: { getLaunchStatementForPaneKey: () => null }
    }
  }
  const statuses: AgentStatusIpcPayload[] = []
  const webContents = {
    isDestroyed: () => false,
    send: (_name: string, status: AgentStatusIpcPayload) => statuses.push(status)
  }
  const owner = { webContentsId: 1, window: { webContents, isDestroyed: () => false } }
  vi.doMock('../../window/app-window-routing', () => ({
    ownerOfTab: () => 'main',
    sendToAllFullWindows: () => {},
    sendToMainWindow: () => {}
  }))
  vi.doMock('../main-process-state', () => ({
    mainProcessState: { core: { runtime } }
  }))
  vi.doMock('../../window/app-window-registry', () => ({
    focusedFullWindow: () => owner,
    fullAppWindows: () => [owner],
    appWindowByKey: () => owner,
    appWindowOfKind: () => null
  }))
  vi.doMock('../../window/window-title-status', () => ({
    notifyWindowTitleAgentStatusEvent: () => {},
    clearWindowTitleAgentStatus: () => {}
  }))
  vi.doMock('../../agent-hooks/server/agent-hook-server', () => ({ agentHookServer: gate.server }))
  try {
    const { installMainWindowAgentStatusListeners } = await import('./main-window-agent-status')
    installMainWindowAgentStatusListeners({ onRecordAgentState: () => {} })
    await gate.triggerQuotaOnA(PANE)
    const failure = statuses.find((status) => status.mainAgent?.outcome === 'failure')
    expect(failure?.mainAgent?.limitSwitchRegistered).toBe(true)
    await gate.followupAndAccept(PANE)
    expect(statuses.at(-1)?.mainAgent?.limitSwitchRegistered).toBeUndefined()
  } finally {
    gate.cleanup()
  }
})
