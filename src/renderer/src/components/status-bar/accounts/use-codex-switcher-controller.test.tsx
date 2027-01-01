// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { useAppStore } from '@/store/index'
import { useCodexSwitcherController } from './use-codex-switcher-controller'

const initialState = useAppStore.getState()

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
})

// "Ubuntu" on A and "ubuntu" on B: no single account was selected, so a switch must still ask.
it('asks after a conflict between WSL distro spellings ends, and claims no account it does not know', async () => {
  const account = (id: string, wslDistro: string) => ({
    id,
    email: 'same@example.test',
    workspaceLabel: `Team ${id}`,
    managedHomePath: `/home/${id}`,
    managedHomeRuntime: 'wsl' as const,
    wslDistro,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  })
  const accounts = [account('a', 'Ubuntu'), account('b', 'ubuntu')]
  // Another window added "c" meanwhile, so only the new list has it.
  const selected = (accountId: string | null) => ({
    accounts: [...accounts, account('c', 'Ubuntu')],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: accountId, ubuntu: accountId } }
  })
  const codexAccounts = {
    list: async () => selected(null),
    select: async (args: { accountId: string | null }) => selected(args.accountId),
    listRecordedPaneLanes: async () => ({ recorded: 'wsl:Ubuntu', late: 'wsl:Ubuntu' }),
    listStalePanes: async () => [
      { ptyId: 'recorded', launchAccountId: 'a', activeAccountId: null },
      { ptyId: 'late', launchAccountId: 'c', activeAccountId: null }
    ]
  }
  vi.stubGlobal('api', { codexAccounts, claudeAccounts: { list: async () => null } })
  vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockResolvedValue({
    foregroundProcess: 'codex',
    hasChildProcesses: true
  })
  const onWslHost = 'remote:server@@term-1'
  const tab = (id: string) => ({
    id,
    ptyId: id,
    worktreeId: 'wt',
    title: 'Codex',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  })
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/tmp'),
      codexManagedAccounts: accounts,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'a', ubuntu: 'b' } }
    },
    fetchSettings: async () => {},
    tabsByWorktree: { wt: [tab('recorded'), tab('late'), tab(onWslHost)] },
    ptyIdsByTabId: { recorded: ['recorded'], late: ['late'], [onWslHost]: [onWslHost] },
    runtimeEnvironments: [
      {
        id: 'server',
        name: 'Ubuntu',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: 'e',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
      }
    ]
  })
  const owner = { target: { kind: 'local' as const }, wslHostDistro: null }
  const { result } = renderHook(() =>
    useCodexSwitcherController(
      { provider: 'codex', session: null, weekly: null, updatedAt: 1, error: null, status: 'ok' },
      {
        owner,
        rateLimits: createEmptyRateLimitState(),
        accounts: null,
        remoteOwner: null,
        refreshRemote: null
      },
      owner
    )
  )

  const target = { runtime: 'wsl' as const, wslDistro: 'UBUNTU' }
  await act(() => result.current.handleSelectAccount(null, target))
  expect(useAppStore.getState().codexRestartNoticeByPtyId).toMatchObject({
    recorded: {
      previousAccountLabel: 'same@example.test (Team a)',
      nextAccountLabel: 'Codex CLI login'
    },
    late: {
      previousAccountLabel: 'same@example.test (Team c)',
      nextAccountLabel: 'Codex CLI login'
    }
  })

  await act(() => result.current.handleSelectAccount('b', target))
  const unrecorded = useAppStore.getState().codexRestartNoticeByPtyId[onWslHost]
  expect(unrecorded).toMatchObject({ nextAccountId: 'b' })
  // Not null: that would claim the terminal runs on the Codex CLI login.
  expect(unrecorded).not.toHaveProperty('previousAccountId')
})
