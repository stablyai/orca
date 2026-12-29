// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { blocksCodexPaneInput } from '@/components/terminal-pane/account-restart/codex-restart-notice-state'
import { useAppStore } from '@/store/index'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { clientOnlyUnverifiableInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { markLiveCodexSessionsForRestart } from './codex-session-restart'

// Codex runs on A. A lost notice lets people type into the wrong account; a needless one blocks them.
const PTY = 'remote:server@@term-1'
const accounts = ['A', 'B', 'C'].map((id) => ({ id, email: id }))
let selected: string | null
let answers: 'with account' | 'without account' | 'none'

function switchTo(
  next: string | null,
  account: Pick<Parameters<typeof markLiveCodexSessionsForRestart>[0], 'owner' | 'target'> = {
    owner: { kind: 'environment', environmentId: 'server' }
  }
): Promise<void> {
  const from = selected
  selected = next
  return markLiveCodexSessionsForRestart({
    previousAccountId: from,
    previousAccountLabel: from ?? 'System default',
    nextAccountId: next,
    nextAccountLabel: next ?? 'System default',
    accounts,
    ...account
  })
}

function shown(): string | undefined {
  const notice = useAppStore.getState().codexRestartNoticeByPtyId[PTY]
  return notice && `${notice.previousAccountLabel} > ${notice.nextAccountLabel}`
}

beforeEach(() => {
  selected = 'A'
  answers = 'with account'
  vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation(async () =>
    answers === 'none'
      ? clientOnlyUnverifiableInspection('timeout')
      : {
          foregroundProcess: 'codex',
          hasChildProcesses: true,
          ...(answers === 'with account'
            ? { codexAccount: { launchId: 'A', selectedId: selected } }
            : {})
        }
  )
  useAppStore.setState({
    codexRestartNoticeByPtyId: {},
    pendingPaneAccountRestarts: {},
    runtimeEnvironments: [],
    tabsByWorktree: {
      wt: [
        {
          id: 'tab',
          ptyId: PTY,
          worktreeId: 'wt',
          title: 'Codex',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    ptyIdsByTabId: { tab: [PTY] }
  })
})

afterEach(() => vi.restoreAllMocks())

it('ends the question once the server says the terminal is back on its account', async () => {
  await switchTo(null)
  expect(shown()).toBe('A > System default')
  await switchTo('A')
  expect(shown()).toBeUndefined()
  await switchTo('B')
  await switchTo('C')
  expect(shown()).toBe('A > C')
  await Promise.all([switchTo('B'), switchTo('A')])
  expect(shown()).toBeUndefined()
})

it('names the real account when this window missed a switch', async () => {
  answers = 'none'
  await switchTo('B')
  expect(shown()).toBeUndefined()
  answers = 'with account'
  await switchTo('C')
  expect(shown()).toBe('A > C')
  await switchTo('B')
  expect(shown()).toBe('A > B')
})

it('keeps asking on a WSL host, whose accounts are this computer’s', async () => {
  vi.mocked(processInspection.inspectRuntimeTerminalProcess).mockResolvedValue({
    foregroundProcess: 'codex',
    hasChildProcesses: true,
    codexAccount: { launchId: null, selectedId: null }
  })
  useAppStore.setState({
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
  await switchTo('B', {
    owner: { kind: 'local' },
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' }
  })
  expect(shown()).toBe('A > B')
})

it('keeps asking where the server does not say', async () => {
  answers = 'none'
  await switchTo('B')
  answers = 'without account'
  await switchTo('C')
  await switchTo('B')
  expect(blocksCodexPaneInput(useAppStore.getState().codexRestartNoticeByPtyId[PTY])).toBe(true)

  answers = 'with account'
  await switchTo('C')
  expect(shown()).toBe('A > C')
})
