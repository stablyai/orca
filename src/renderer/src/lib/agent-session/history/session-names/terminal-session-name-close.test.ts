// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import type { RpcMethodName } from '../../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { CreateTerminalTabCommand } from '../../../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import { resolveTerminalTabTitle } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { getSavedTerminalSessionName } from './terminal-session-names'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  const base = runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
  async function callRuntimeRpc<TResult>(
    target: Parameters<typeof actual.callRuntimeRpc>[0],
    method: RpcMethodName,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (
      target.kind === 'local' &&
      method === 'terminal.create' &&
      typeof params === 'object' &&
      params !== null &&
      'windowTabCreate' in params
    ) {
      const parsed = CreateTerminalTabCommand.parse(params.windowTabCreate)
      const reply = await layoutApplyTestTransport.call({ command: parsed })
      const response = reply.ok
        ? { terminal: { ptyId: 'pty-created' }, frameSeq: reply.frameSeq }
        : { refused: reply.code, frameSeq: reply.frameSeq }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.create callers expect WindowTabCreateReply.
      return response as TResult
    }
    return base.callRuntimeRpc<TResult>(target, method, params, options)
  }
  return { ...base, callRuntimeRpc }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WT = 'wt-1'
const LEAF = '00000000-0000-4000-8000-000000000001'

/** One local worktree with one terminal tab running a Claude session. */
function seedClaudeTab(sessionId: string): void {
  const tab: TerminalTab = {
    id: 'tab-1',
    ptyId: null,
    worktreeId: WT,
    title: 'claude',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree: { [WT]: [tab] },
    terminalLayoutsByTabId: {
      'tab-1': { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        `tab-1:${LEAF}`,
        {
          state: 'working',
          prompt: '',
          updatedAt: 1,
          stateStartedAt: 1,
          agentType: 'claude',
          paneKey: `tab-1:${LEAF}`,
          tabId: 'tab-1',
          worktreeId: WT,
          providerSession: { key: 'session_id', id: sessionId },
          stateHistory: []
        }
      ]
    ]),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {},
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
}

// STA-11180: a tab renamed and then closed (Ctrl+W) must not come back under its old title.
describe('terminal titles across close and Session History resume', () => {
  let main: TabsDrawnFromMain | undefined

  afterEach(() => {
    main?.close()
    main = undefined
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('preserves launchAgent and seeds eligible provider titles on local resume', async () => {
    useAppStore.setState({ activeWorktreeId: WT, activeWorkspaceExecutionHostId: 'local' })
    main = await drawTabsFromMain(useAppStore)
    launchAiVaultSessionInNewTab({
      agent: 'antigravity',
      worktreeId: WT,
      command: 'antigravity',
      cwd: '/repo',
      providerSession: { key: 'conversation_id', id: 'original' },
      aiVaultTitle: { title: ' Project plan ', kind: 'named' }
    })
    await main.settle()
    const [tab] = useAppStore.getState().tabsByWorktree[WT]
    expect(tab).toMatchObject({
      launchAgent: 'antigravity',
      customTitle: null,
      startupCwd: '/repo',
      aiVaultTitle: {
        agent: 'antigravity',
        sessionId: 'original',
        title: 'Project plan',
        kind: 'named'
      }
    })
    expect(resolveTerminalTabTitle(tab, false)).toBe('Project plan')
  })

  it.each([
    ['gemini', 'Source', { key: 'session_id', id: 'source' }],
    ['codex', 'Source', undefined],
    ['claude', '<system-reminder>internal</system-reminder>', { key: 'session_id', id: 'source' }],
    ['claude', 'Claude 4bacae20', { key: 'session_id', id: '4bacae20-1234-5678' }]
  ] as const)(
    'keeps %s launchAgent without seeding an ineligible provider title',
    async (agent, title, providerSession) => {
      useAppStore.setState({ activeWorktreeId: WT, activeWorkspaceExecutionHostId: 'local' })
      main = await drawTabsFromMain(useAppStore)
      launchAiVaultSessionInNewTab({
        agent,
        worktreeId: WT,
        command: agent,
        cwd: '/repo',
        providerSession,
        aiVaultTitle: { title }
      })
      await main.settle()
      const [tab] = useAppStore.getState().tabsByWorktree[WT]
      expect(tab).toMatchObject({ launchAgent: agent, customTitle: null, startupCwd: '/repo' })
      expect(tab.aiVaultTitle).toBeUndefined()
      expect(resolveTerminalTabTitle(tab, false)).toBe('Terminal 1')
    }
  )

  it('keeps the name for Session History and for reopening the closed tab', async () => {
    seedClaudeTab('s-1')
    main = await drawTabsFromMain(useAppStore)
    useAppStore.getState().setTabCustomTitle('tab-1', 'My name')
    await main.settle()
    useAppStore.getState().closeTab('tab-1')
    await main.settle()
    expect(useAppStore.getState().tabsByWorktree[WT] ?? []).toHaveLength(0)
    expect(getSavedTerminalSessionName('local', 'claude', 's-1')).toBe('My name')
    expect(useAppStore.getState().recentlyClosedTerminalTabsByWorktree[WT]?.[0]?.customTitle).toBe(
      'My name'
    )
  })

  it('reopening the tab and resuming its session from History both show the name', async () => {
    seedClaudeTab('s-2')
    main = await drawTabsFromMain(useAppStore)
    useAppStore.getState().setTabCustomTitle('tab-1', 'Renamed')
    await main.settle()
    useAppStore.getState().closeTab('tab-1')
    await main.settle()
    expect(useAppStore.getState().reopenClosedTab(WT)).toBe(true)
    await main.settle()
    expect((useAppStore.getState().tabsByWorktree[WT] ?? []).map((tab) => tab.customTitle)).toEqual(
      ['Renamed']
    )
    const { tabId } = launchAiVaultSessionInNewTab({
      agent: 'claude',
      worktreeId: WT,
      command: 'claude --resume s-2',
      aiVaultTitle: { title: 'Provider name' },
      providerSession: { key: 'session_id', id: 's-2' }
    })
    await main.settle()
    const resumed = useAppStore.getState().tabsByWorktree[WT]?.find((tab) => tab.id === tabId)
    expect(resumed?.customTitle).toBe('Renamed')
    expect(resumed?.aiVaultTitle?.title).toBe('Provider name')
    assert.isDefined(resumed)
    expect(resolveTerminalTabTitle(resumed, false)).toBe('Renamed')
  })

  it('saves no name for an unrenamed tab and forgets a cleared one', async () => {
    seedClaudeTab('s-3')
    main = await drawTabsFromMain(useAppStore)
    useAppStore.getState().closeTab('tab-1')
    await main.settle()
    expect(getSavedTerminalSessionName('local', 'claude', 's-3')).toBeNull()

    main.close()
    seedClaudeTab('s-4')
    main = await drawTabsFromMain(useAppStore)
    useAppStore.getState().setTabCustomTitle('tab-1', 'Temp')
    await main.settle()
    useAppStore.getState().setTabCustomTitle('tab-1', null)
    await main.settle()
    useAppStore.getState().closeTab('tab-1')
    await main.settle()
    expect(getSavedTerminalSessionName('local', 'claude', 's-4')).toBeNull()
  })
})
