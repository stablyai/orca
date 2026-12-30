import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSwitchRow } from './branch-switch-agent-blocker'
import { createBranchSwitchHost } from './runtime-branch-switch-host'

const NOW = 1_750_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

function terminalSwitch() {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const row: AgentSwitchRow = {
    paneKey: 'pane',
    tabId: 'tab',
    connectionId: null,
    state: 'working',
    receivedAt: NOW
  }
  const terminal = {
    ptyId: 'pty',
    incarnationId: 'first',
    worktreeId: 'repo::/project/nested',
    connected: true,
    connectionId: null,
    isWsl: false,
    wslDistro: null
  }
  const terminals = [terminal]
  const host = createBranchSwitchHost({
    getStore: () => null,
    readAgentRows: () => [row],
    readAgentPaneRows: () => [row],
    currentAgent: () => row,
    pinnedChatFolder: () => '/project',
    observedPane: () => ({ kind: 'unobserved' }),
    ptys: () => terminals,
    paneOf: () => ({ paneKey: 'pane', tabId: 'tab' }),
    terminalHandlesOf: () => [],
    hasSyncedTab: () => false,
    savedTabIds: () => [],
    folderWorkspacePaths: () => new Map(),
    probeProcess: async () => null,
    notifyBranchChanged: () => {}
  })
  return { row, terminal, terminals, blocker: () => host.getAgentSwitchBlocker('/project') }
}

it('protects a nested terminal whose busy hook omitted its workspace', async () => {
  const { blocker, row } = terminalSwitch()
  expect(await blocker()).toEqual(expect.any(String))
  row.state = 'done'
  expect(await blocker()).toBeNull()
})

it('protects the folder a working chat kept after moving to another workspace', async () => {
  const { blocker, row } = terminalSwitch()
  row.worktreeId = 'repo::/elsewhere'
  row.structuredHost = 'owned'
  expect(await blocker()).toEqual(expect.any(String))
  row.state = 'done'
  expect(await blocker()).toBeNull()
})

it('still blocks when the hook changes workspace during the literal probe', async () => {
  const { blocker, row, terminal } = terminalSwitch()
  row.worktreeId = terminal.worktreeId
  const pending = blocker()
  row.worktreeId = 'repo::/elsewhere'
  expect(await pending).toEqual(expect.any(String))
})

it('rejects competing pane claims before filtering by checkout', async () => {
  const { blocker, terminals, terminal } = terminalSwitch()
  terminals.push({ ...terminal, ptyId: 'other', worktreeId: 'repo::/elsewhere' })
  expect(await blocker()).toBeNull()
  terminals.pop()
  expect(await blocker()).toEqual(expect.any(String))
})

it('does not carry a busy row across a terminal replacement during the probe', async () => {
  const { blocker, terminal } = terminalSwitch()
  expect(await blocker()).toEqual(expect.any(String))
  const pending = blocker()
  terminal.incarnationId = 'replacement'
  expect(await pending).toBeNull()
})
