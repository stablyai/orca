import { findClaudeWslSwitchSessions } from '../agent-session/accounts/claude/claude-wsl-switch-sessions'
import { beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ClaudeRateLimitAccountsState } from '#shared/agent-accounts/managed-account-types'
import { claudeAccountMovePromptStore as prompts } from './claude-account-move-prompt'
import { askAboutClaudeSessions } from './claude-account-session-moves'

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

function partial<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only the fields each fixture sets.
  return value as T
}

const accounts = (activeAccountId: string): ClaudeRateLimitAccountsState => ({
  accounts: [],
  activeAccountId,
  activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
})
const pick = (runtime: 'host' | 'wsl', manualSwitchId?: string) =>
  askAboutClaudeSessions({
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
  const names = ['idle', 'busy', 'moved', 'windows', 'shared']
  const row = (name: string) => ({
    paneKey: makePaneKey(name, LEAF),
    agentType: 'claude',
    executionHost: name === 'shared' ? 'shared' : undefined,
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
  const state = {
    settings: { claudeManagedAccounts: saved },
    tabsByWorktree: { 'wt-1': names.map((id) => ({ id })) },
    ptyIdsByTabId: Object.fromEntries(names.map((id) => [id, [`pty-${id}`]])),
    terminalLayoutsByTabId: Object.fromEntries(
      names.map((id) => [id, { ptyIdsByLeafId: { [LEAF]: `pty-${id}` } }])
    ),
    agentStatusByPaneKey: statuses.replace(
      partial(names.map((name) => [makePaneKey(name, LEAF), row(name)]))
    )
  }
  useAppStore.setState(partial(state))
  expect(
    findClaudeWslSwitchSessions({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
      fromAccountId: 'prev',
      toAccountId: 'next'
    })
  ).toMatchObject({
    move: [{ ptyId: 'pty-idle' }, { ptyId: 'pty-busy' }],
    behind: 0,
    unchecked: 0,
    elsewhere: 0
  })
  await pick('wsl')
  await vi.waitFor(() =>
    expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-idle': 'claude' })
  )
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  expect(prompts.get()).toBeNull()
})

it('says once that a move could not be followed when its status is gone', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(partial(offer('one')))
    .mockResolvedValueOnce(partial({ action: 'admitted' }))
    .mockResolvedValueOnce(partial({ action: 'none' }))
  await pick('host', 'switch')
  prompts.get()!.answer(true)
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
})

it.each(['question', 'error'])('ignores a late %s of an older pick', async (late) => {
  const first = Promise.withResolvers<never>()
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(partial(offer('one')))
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(partial({ action: 'none' }))
  await pick('host', 'first')
  prompts.get()!.answer(true)
  await pick('host', 'second')
  if (late === 'question') {
    first.resolve(partial(offer('stale')))
  } else {
    first.reject(new Error('gone'))
  }
  await new Promise((resolve) => setTimeout(resolve))
  expect(prompts.get()).toBeNull()
  expect(toast.warning).not.toHaveBeenCalled()
  expect(toast.error).not.toHaveBeenCalled()
})

it('does not confirm an older pick whose question could not be loaded', async () => {
  const first = Promise.withResolvers<never>()
  vi.mocked(callRuntimeRpc)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(partial({ action: 'none' }))
  const older = pick('host', 'first')
  await pick('host', 'second')
  first.reject(new Error('timeout'))
  expect(await older).toBe('handled')
})

it('still says what a move left behind when a WSL pick follows it', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(partial(offer('one')))
    .mockResolvedValueOnce(partial({ action: 'admitted' }))
    .mockResolvedValueOnce(partial({ action: 'progress', done: true, skipped: { stopped: 1 } }))
  await pick('host', 'switch')
  prompts.get()!.answer(true)
  await pick('wsl')
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
})

it('never says that sessions stayed running after Move all', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(partial(offer('one')))
    .mockResolvedValueOnce(partial({ action: 'admitted' }))
    .mockResolvedValueOnce(partial({ action: 'progress', done: true, skipped: { busy: 2 } }))
  await pick('host', 'switch')
  prompts.get()!.answer(true)
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
  expect(vi.mocked(toast.warning).mock.calls[0][1]?.description).toBeUndefined()
})

it.each([
  [{ workingCount: 0 }, 0],
  [{}, 3]
])('warns by the sessions at work, or by the live ones of an older host', async (host, count) => {
  vi.mocked(callRuntimeRpc).mockResolvedValueOnce(
    partial({ ...offer('one'), liveCount: 3, ...host })
  )
  await pick('host', 'switch')
  expect(prompts.get()?.workingCount).toBe(count)
})

it('tells a server that this window asks about its sessions', async () => {
  await selectClaudeProviderAccount(
    { kind: 'environment', environmentId: 'server' },
    { accountId: 'a', runtime: 'host' }
  )
  expect(callRuntimeRpc).toHaveBeenCalledWith(
    expect.anything(),
    'accounts.selectClaude',
    { accountId: 'a', runningSessions: 'ask', asksToMove: true },
    expect.anything()
  )
})
