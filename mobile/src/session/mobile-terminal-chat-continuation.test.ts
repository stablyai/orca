import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusOrchestrationContext } from '../../../src/shared/agent-status/contracts/agent-status-types'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'

const mocks = vi.hoisted(() => ({
  preflight: vi.fn(),
  resume: vi.fn(),
  inspectRequest: vi.fn(),
  inspectInterpret: vi.fn(),
  exitWaitRequest: vi.fn(),
  triggerError: vi.fn()
}))

vi.mock('../platform/haptics/haptics', () => ({
  triggerError: mocks.triggerError
}))

vi.mock('./native-chat/agent-session/mobile-structured-agent-session-launch', () => ({
  preflightMobileStructuredAgentResume: mocks.preflight,
  resumeMobileStructuredAgentSession: mocks.resume
}))

vi.mock('../terminal/host-operations/mobile-terminal-operations', () => ({
  terminalProcessInspect: {
    request: mocks.inspectRequest,
    interpret: mocks.inspectInterpret
  },
  terminalExitWait: {
    request: mocks.exitWaitRequest
  }
}))

import { continueMobileTerminalInChat } from './mobile-terminal-chat-continuation'

type TerminalTab = Extract<MobileSessionTab, { type: 'terminal' }>

function makeTab(orchestration?: AgentStatusOrchestrationContext): TerminalTab {
  return {
    type: 'terminal',
    id: 'tab-worker',
    isActive: true,
    title: 'Antigravity',
    terminal: 'term-worker',
    agentStatus: {
      agentType: 'antigravity',
      paneKey: 'tab-worker:leaf-1',
      state: 'working',
      prompt: 'Run task',
      updatedAt: 1,
      stateStartedAt: 1,
      stateHistory: [],
      worktreeId: 'wt-1',
      providerSession: { key: 'session_id', id: 'conv-1' },
      ...(orchestration ? { orchestration } : {})
    }
  }
}

function makeScope(tab: TerminalTab) {
  const handleCloseSessionTab = vi.fn(async () => true)
  const showToast = vi.fn()
  const creatingTerminalRef: { current: string | null } = { current: null }
  const sessionTabsRef: { current: MobileSessionTab[] } = { current: [tab] }
  const scope = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: operations using client are mocked above.
    client: {} as RpcClient,
    worktreeId: 'wt-1',
    creatingTerminalRef,
    setCreating: vi.fn(),
    pendingSelectionRef: { current: null },
    fetchSessionTabs: vi.fn(async () => {}),
    showToast,
    hostCapabilities: [],
    handleCloseSessionTab,
    sessionTabsRef
  }
  return { scope, handleCloseSessionTab, showToast }
}

describe('continueMobileTerminalInChat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inspectRequest.mockResolvedValue({ ok: true })
    mocks.inspectInterpret.mockReturnValue({
      foregroundProcess: 'agy',
      hasChildProcesses: true,
      runningWork: 'running'
    })
  })

  it('leaves the worker terminal open when host preflight refuses with workerTaskOpen', async () => {
    mocks.preflight.mockResolvedValue({
      kind: 'unsupported',
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'workerTaskOpen' }
      }
    })
    const tab = makeTab()
    const { scope, handleCloseSessionTab, showToast } = makeScope(tab)

    await continueMobileTerminalInChat(scope, {
      tab,
      terminal: 'term-worker',
      agent: 'antigravity',
      providerSessionId: 'conv-1',
      paneKey: 'tab-worker:leaf-1'
    })

    expect(mocks.preflight).toHaveBeenCalledWith(expect.anything(), 'wt-1', 'antigravity', {
      providerSessionId: 'conv-1',
      closingPaneKeys: ['tab-worker:leaf-1']
    })
    expect(handleCloseSessionTab).not.toHaveBeenCalled()
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('open worker task'), 4000)
  })

  it('aborts before closing when an active Dispatch claims the terminal during preflight', async () => {
    const tab = makeTab()
    const { scope, handleCloseSessionTab, showToast } = makeScope(tab)
    mocks.preflight.mockImplementation(async () => {
      scope.sessionTabsRef.current = [
        makeTab({ taskId: 'task-1', dispatchId: 'dispatch-1', dispatchStatus: 'dispatched' })
      ]
      return null
    })

    await continueMobileTerminalInChat(scope, {
      tab,
      terminal: 'term-worker',
      agent: 'antigravity',
      providerSessionId: 'conv-1',
      paneKey: 'tab-worker:leaf-1'
    })

    expect(handleCloseSessionTab).not.toHaveBeenCalled()
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('changed'), 4000)
  })
})
