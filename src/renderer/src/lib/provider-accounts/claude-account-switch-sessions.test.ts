import { beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { claudeAccountMovePromptStore as prompts } from './claude-account-switch-prompt'
import { handleRunningClaudeSessionsAfterSwitch } from './claude-account-switch-sessions'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn()
  })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('../agent-session/accounts/agent-account-restart-startup', () => ({
  resolveAgentAccountRestartResumeStartup: () => ({ command: 'claude --resume' })
}))
vi.mock('../agent-session/accounts/codex-pane-selection-lane', async (original) => ({
  ...(await original<object>()),
  resolveCodexPaneSelectionLane: ({ ptyId }: { ptyId: string }) => ({
    laneKey: ptyId === 'pty-windows' ? 'host' : 'wsl:Ubuntu'
  })
}))

const accounts = (activeAccountId: string): ClaudeRateLimitAccountsState => ({
  accounts: [],
  activeAccountId,
  activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
})
const pick = (runtime: 'host' | 'wsl', manualSwitchId?: string) =>
  handleRunningClaudeSessionsAfterSwitch({
    owner: { kind: 'local' },
    target: runtime === 'wsl' ? { runtime, wslDistro: 'Ubuntu' } : { runtime },
    before: { state: accounts('prev'), accountId: 'prev' },
    after: { state: accounts('next'), accountId: 'next' },
    manualSwitchId
  })
const offer = (offerId: string) => ({ action: 'offer', offerId, count: 2, liveCount: 0 })

beforeEach(() => {
  vi.clearAllMocks()
  prompts.set(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('restarts the idle terminals of the picked WSL distro, and only those, without asking', async () => {
  const LEAF = '11111111-1111-4111-8111-111111111111'
  const names = ['idle', 'busy', 'moved', 'windows']
  const row = (name: string) => ({
    paneKey: makePaneKey(name, LEAF),
    agentType: 'claude',
    state: name === 'busy' ? 'working' : 'done',
    worktreeId: 'wt-1',
    tabId: name,
    leafId: LEAF,
    stateStartedAt: 1,
    stateHistory: [],
    providerSession: {
      key: 'session_id',
      id: name,
      transcriptPath: `/home/me/${name === 'moved' ? 'next' : 'prev'}/projects/x/${name}.jsonl`
    }
  })
  const saved = ['prev', 'next'].map((id) => ({ id, wslLinuxAuthPath: `/home/me/${id}` }))
  const statuses = useAppStore.getState().agentStatusByPaneKey
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the finder reads only these fields of each tab, row and account.
  const state = {
    settings: { claudeManagedAccounts: saved } as unknown as GlobalSettings,
    tabsByWorktree: { 'wt-1': names.map((id) => ({ id })) },
    ptyIdsByTabId: Object.fromEntries(names.map((id) => [id, [`pty-${id}`]])),
    terminalLayoutsByTabId: Object.fromEntries(
      names.map((id) => [id, { ptyIdsByLeafId: { [LEAF]: `pty-${id}` } }])
    ),
    agentStatusByPaneKey: statuses.replace(
      names.map((name) => [makePaneKey(name, LEAF), row(name) as never])
    )
  } as never
  useAppStore.setState(state)
  await pick('wsl')
  await vi.waitFor(() =>
    expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-idle': 'claude' })
  )
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  expect(prompts.get()).toBeNull()
})

it('says once that a move could not be followed when its status is gone', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(offer('one') as never)
    .mockResolvedValueOnce({ action: 'admitted' } as never)
    .mockResolvedValueOnce({ action: 'none' } as never)
  await pick('host', 'switch')
  prompts.get()!.answer(true)
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
})

it('ignores a new question for an older pick', async () => {
  const late = Promise.withResolvers<never>()
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(offer('one') as never)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ action: 'none' } as never)
  await pick('host', 'first')
  prompts.get()!.answer(true)
  await pick('host', 'second')
  late.resolve(offer('stale') as never)
  await new Promise((resolve) => setTimeout(resolve))
  expect(prompts.get()).toBeNull()
  expect(toast.warning).not.toHaveBeenCalled()
})
