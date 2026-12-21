import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const PTY = 'pty-terminal-view'
const LEAF = '11111111-1111-4111-8111-111111111111'
let runtime: OrcaRuntimeService | null = null

afterEach(async () => {
  await runtime?.onPtyExit(PTY, 0)
  runtime = null
})

async function terminalViewPane(
  rows: AgentStatusIpcPayload[] = []
): Promise<{ host: OrcaRuntimeService; handle: string }> {
  const host = new OrcaRuntimeService(partialRuntimeStore({}), undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => rows.filter((row) => row.paneKey === paneKey)
  })
  runtime = host
  host.attachWindow(1)
  await host.syncWindowGraph(1, {
    tabs: [
      {
        tabId: 'tab-1',
        worktreeId: 'repo::/wt',
        title: 'Terminal 1',
        activeLeafId: LEAF,
        layout: { type: 'leaf', leafId: LEAF }
      }
    ],
    leaves: [
      {
        tabId: 'tab-1',
        worktreeId: 'repo::/wt',
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: PTY,
        paneTitle: null,
        title: 'Terminal 1'
      }
    ]
  })
  registerBoundPty(host, PTY, 'repo::/wt', null, {
    tabId: 'tab-1',
    leafId: LEAF,
    terminalHandle: 'term_1',
    incarnationId: 'inc-1',
    agentLaunchAuthority: { launchToken: 'tok-1', launchAgent: 'claude' }
  })
  const handle = host.getTerminalHandleForPaneKey(makePaneKey('tab-1', LEAF))
  if (!handle) {
    throw new Error('the pane has no terminal handle')
  }
  return { host, handle }
}

/** The program in front of the pane's terminal, as the host's process group read reports it. */
function foregroundOf(
  host: OrcaRuntimeService,
  front: { name: string; shell: boolean }
): { namesAsked: number } {
  const reads = { namesAsked: 0 }
  host.setPtyController({
    spawn: async () => ({ id: PTY }),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => front.name,
    confirmForegroundProcess: async () => {
      reads.namesAsked += 1
      return front.name
    },
    supportsForegroundObservation: () => true,
    inspectProcess: async () => ({
      foregroundProcess: front.name,
      hasChildProcesses: !front.shell,
      foregroundObservation: {
        ptyId: PTY,
        ptyIncarnationId: 'inc-1',
        authorityGeneration: 'gen-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: front.shell ? 'shell' : 'non-shell',
        processName: front.name
      }
    })
  })
  return reads
}

async function stopAgent(host: OrcaRuntimeService, handle: string): Promise<void> {
  host.onPtyData(PTY, '\x1b]133;C\x07', 1)
  host.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
  await vi.waitFor(async () =>
    expect((await host.getTerminalAgentStatus(handle)).suspended).toBe(true)
  )
}

const resume = {
  mode: 'resume',
  agent: 'claude',
  sessionId: 'session-1',
  transcriptPath: null
} as const

// An agent in terminal view is no chat pane the watchdog follows; its Ctrl+Z must still hold its session.
it('reports a Ctrl+Z stopped agent in terminal view as suspended and refuses to resume it', async () => {
  const { host, handle } = await terminalViewPane()
  host.onPtyData(PTY, '\x1b]133;C\x07', 1)
  // 128 + SIGTSTP: the shell reports the stopped job as the command's finish.
  host.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
  await vi.waitFor(async () =>
    expect((await host.getTerminalAgentStatus(handle)).suspended).toBe(true)
  )
  await expect(host.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
    ok: false,
    reason: 'suspended'
  })
})

// The exited agent's resume-only row outlives it; a later command's Ctrl+Z is not the agent's.
it('does not read a later command stopped after the agent exited as the agent suspended', async () => {
  const exitedAgentRow: AgentStatusIpcPayload = {
    paneKey: makePaneKey('tab-1', LEAF),
    tabId: 'tab-1',
    worktreeId: 'repo::/wt',
    connectionId: null,
    state: 'done',
    prompt: '',
    agentType: 'claude',
    receivedAt: 1,
    stateStartedAt: 1,
    providerSession: { key: 'session_id', id: 'session-1' },
    providerSessionOnly: true
  }
  const { host, handle } = await terminalViewPane([exitedAgentRow])
  host.onPtyData(PTY, '\x1b]133;C\x07', 1)
  host.onPtyData(PTY, '\x1b]133;D;0\x07', 2)
  // vim, then Ctrl+Z.
  host.onPtyData(PTY, '\x1b]133;C\x07', 3)
  host.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect((await host.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  await expect(host.restartPaneAgentOnHost(handle, resume)).resolves.not.toEqual({
    ok: false,
    reason: 'suspended'
  })
})

// Only the stopped agent itself in front ends its stop: vim run meanwhile is no `fg`, and a resume would kill it.
it('keeps the agent suspended while another program runs in front', async () => {
  const { host, handle } = await terminalViewPane()
  const front = { name: 'bash', shell: true }
  const reads = foregroundOf(host, front)
  await stopAgent(host, handle)
  Object.assign(front, { name: 'vim', shell: false })
  host.onPtyData(PTY, '\x1b]133;C\x07', 3)
  // The read in front saw a non-shell and asked its name, which is not the agent's.
  await vi.waitFor(() => expect(reads.namesAsked).toBeGreaterThan(0))
  expect((await host.getTerminalAgentStatus(handle)).suspended).toBe(true)
  await expect(host.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
    ok: false,
    reason: 'suspended'
  })
})

// `kill -KILL %1`: the hook server's probe at the kill's mark proves the stopped agent gone.
it('ends the suspension once the stopped agent is proven gone after a later command', async () => {
  const { host, handle } = await terminalViewPane()
  foregroundOf(host, { name: 'bash', shell: true })
  await stopAgent(host, handle)
  const paneKey = makePaneKey('tab-1', LEAF)
  // Where no host proves it, the stop's own mark is reported as an exit: that is no proof.
  host.observeWorkerAgentExit(paneKey)
  expect((await host.getTerminalAgentStatus(handle)).suspended).toBe(true)
  host.onPtyData(PTY, '\x1b]133;C\x07', 3)
  host.onPtyData(PTY, '\x1b]133;D;0\x07', 4)
  host.observeWorkerAgentExit(paneKey)
  expect((await host.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  await expect(host.restartPaneAgentOnHost(handle, resume)).resolves.not.toEqual({
    ok: false,
    reason: 'suspended'
  })
})
