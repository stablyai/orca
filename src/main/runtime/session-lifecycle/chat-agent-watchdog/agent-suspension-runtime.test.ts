import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import type * as HostProcessReader from '../../../agent-hooks/server/exits/windows-hook-agent-process'
import { readAgentProcess } from '#shared/agent-status/process/agent-process-presence-probe'
import type { AgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import { agentProcessStartedBefore, stopMomentNow } from './agent-process-start-order'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

/** Pids a test puts in front of their terminal: a test runner has no terminal whose foreground group it could hand
 *  a process, so only that fact is stood in for; the process itself is read for real. */
const inFront = new Set<number>()
vi.mock('../../../agent-hooks/server/exits/windows-hook-agent-process', async (importOriginal) => {
  const real = await importOriginal<typeof HostProcessReader>()
  return {
    ...real,
    readHostAgentProcess: async (pid: number) => {
      const observed = await real.readHostAgentProcess(pid)
      return observed.verdict === 'live' && inFront.has(pid)
        ? { ...observed, foreground: true }
        : observed
    }
  }
})

/** The foreground read the chat watchdog takes, with its own finish evidence already forgotten. */
class WatchdogReadRuntime extends OrcaRuntimeService {
  watchdogRead(): Promise<string> {
    return this.parts.restarts.agentSuspensions.readAgentForeground(PTY, 'claude', false)
  }
}

const PTY = 'pty-terminal-view'
const LEAF = '11111111-1111-4111-8111-111111111111'
let runtime: WatchdogReadRuntime | null = null
const agentProcesses: ChildProcess[] = []

afterEach(async () => {
  await runtime?.parts.exits.onPtyExit(PTY, 0)
  runtime = null
  for (const child of agentProcesses.splice(0)) {
    child.kill('SIGKILL')
  }
  inFront.clear()
})

async function terminalViewPane(
  rows: AgentStatusIpcPayload[] = [],
  hookProcess: AgentProcessIdentity | null | (() => AgentProcessIdentity | null) = null
): Promise<{ host: WatchdogReadRuntime; handle: string }> {
  const host = new WatchdogReadRuntime(partialRuntimeStore({}), undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => rows.filter((row) => row.paneKey === paneKey),
    readHookAgentProcess: () => (typeof hookProcess === 'function' ? hookProcess() : hookProcess)
  })
  runtime = host
  host.parts.graph.attachWindow(1)
  await host.parts.graph.syncWindowGraph(1, {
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
  const handle = host.parts.records.getTerminalHandleForPaneKey(makePaneKey('tab-1', LEAF))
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
  host.parts.ptyHost.setPtyController({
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
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 1)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
  await vi.waitFor(async () =>
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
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
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 1)
  // 128 + SIGTSTP: the shell reports the stopped job as the command's finish.
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
  await vi.waitFor(async () =>
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  )
  await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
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
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 1)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;0\x07', 2)
  // vim, then Ctrl+Z.
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.not.toEqual({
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
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
  // The read in front saw a non-shell and asked its name, which is not the agent's.
  await vi.waitFor(() => expect(reads.namesAsked).toBeGreaterThan(0))
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
    ok: false,
    reason: 'suspended'
  })
})

// `kill -KILL %1`: the hook server's probe at the kill's mark proves the stopped agent gone.
it('ends the suspension once the stopped agent is proven gone after a later command', async () => {
  const agentRow: AgentStatusIpcPayload = {
    paneKey: makePaneKey('tab-1', LEAF),
    tabId: 'tab-1',
    worktreeId: 'repo::/wt',
    connectionId: null,
    state: 'working',
    prompt: '',
    agentType: 'claude',
    receivedAt: 1,
    stateStartedAt: 1,
    providerSession: { key: 'session_id', id: 'session-1' }
  }
  const { host, handle } = await terminalViewPane([agentRow])
  foregroundOf(host, { name: 'bash', shell: true })
  await stopAgent(host, handle)
  const paneKey = makePaneKey('tab-1', LEAF)
  // Where no host proves it, the stop's own mark is reported as an exit: that is no proof.
  host.parts.workers.observeWorkerAgentExit(paneKey)
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;0\x07', 4)
  // Another agent run meanwhile ended: its proof names its own process, which the stopped one never reported.
  host.parts.workers.observeWorkerAgentExit(paneKey, {
    pid: 4242,
    platform: 'linux',
    startTime: 'other-agent'
  })
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  // Where no host names a process, only the stopped job's own conversation tells its end.
  agentRow.providerSession = { key: 'session_id', id: 'other-conversation' }
  host.parts.workers.observeWorkerAgentExit(paneKey)
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  agentRow.providerSession = undefined
  host.parts.workers.observeWorkerAgentExit(paneKey)
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  agentRow.providerSession = { key: 'session_id', id: 'session-1' }
  host.parts.workers.observeWorkerAgentExit(paneKey)
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.not.toEqual({
    ok: false,
    reason: 'suspended'
  })
})

/** A real process standing in for the agent its hooks reported, stopped as Ctrl+Z stops it. */
async function stoppedAgentProcess(): Promise<{
  child: ChildProcess
  identity: AgentProcessIdentity
}> {
  // Its own session, with no terminal: running again, it is behind every shell, as `bg` leaves it.
  const child = spawn('sleep', ['60'], { stdio: 'ignore', detached: true })
  agentProcesses.push(child)
  const pid = child.pid
  if (!pid) {
    throw new Error('the stand-in agent did not start')
  }
  child.kill('SIGSTOP')
  let startTime = ''
  await vi.waitFor(async () => {
    const observed = await readAgentProcess(pid)
    expect(observed.verdict === 'live' && observed.stopped).toBe(true)
    startTime = observed.verdict === 'live' ? observed.startTime : ''
  })
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux'
  return { child, identity: { pid, platform, startTime } }
}

// Its own process, not a name in front, tells the stop: vim keeps it, `bg` keeps it (the agent still holds its
// session behind the shell), and only running in front of its terminal again (`fg`, node-run agents too) ends it.
it.skipIf(process.platform === 'win32')(
  'keeps the stop while the agent is stopped or runs in the background and ends it once it runs in front',
  async () => {
    const { child, identity } = await stoppedAgentProcess()
    const { host, handle } = await terminalViewPane([], identity)
    await stopAgent(host, handle)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    child.kill('SIGCONT')
    let running = await readAgentProcess(identity.pid)
    await vi.waitFor(async () => {
      running = await readAgentProcess(identity.pid)
      expect(running.verdict === 'live' && !running.stopped).toBe(true)
    })
    expect(running.verdict === 'live' && running.foreground).toBe(false)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
      ok: false,
      reason: 'suspended'
    })
    inFront.add(identity.pid)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  }
)

// A probe that finds the stopped process gone ends the stop at once, with no command run since.
it.skipIf(process.platform === 'win32')(
  'ends the stop when the stopped agent process is gone before any later command',
  async () => {
    const { child, identity } = await stoppedAgentProcess()
    const { host, handle } = await terminalViewPane([], identity)
    await stopAgent(host, handle)
    child.kill('SIGKILL')
    await once(child, 'exit')
    host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF))
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
    await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.not.toEqual({
      ok: false,
      reason: 'suspended'
    })
  }
)

// Two agents stopped in one shell are two jobs: the second one's end leaves the first one's session held.
it.skipIf(process.platform === 'win32')(
  'keeps the first stopped agent held when a second agent stopped in the same terminal ends',
  async () => {
    const first = await stoppedAgentProcess()
    const second = await stoppedAgentProcess()
    let reported = first.identity
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    await stopAgent(host, handle)
    reported = second.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    second.child.kill('SIGKILL')
    await once(second.child, 'exit')
    const paneKey = makePaneKey('tab-1', LEAF)
    host.parts.workers.observeWorkerAgentExit(paneKey, second.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    await expect(host.parts.restarts.restartPaneAgentOnHost(handle, resume)).resolves.toEqual({
      ok: false,
      reason: 'suspended'
    })
    first.child.kill('SIGKILL')
    await once(first.child, 'exit')
    host.parts.workers.observeWorkerAgentExit(paneKey, first.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  }
)

// Stopped before its hooks named its process, then `fg` and stopped again naming it in the same conversation: one
// job, whose proven exit ends the stop. Only Linux orders a start against the stop; elsewhere both holds stay.
it.skipIf(process.platform !== 'linux')(
  'ends the stop when an agent first stopped without its process exits after naming it',
  async () => {
    const agent = await stoppedAgentProcess()
    let reported: AgentProcessIdentity | null = null
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1,
      providerSession: { key: 'session_id', id: 'session-1' }
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    // Starts count in hundredths: a stop within the start's own tick cannot be ordered after it.
    await vi.waitFor(() =>
      expect(agentProcessStartedBefore(agent.identity, stopMomentNow())).toBe(true)
    )
    await stopAgent(host, handle)
    reported = agent.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    agent.child.kill('SIGKILL')
    await once(agent.child, 'exit')
    host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF), agent.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBeUndefined()
  }
)

// One agent stopped before its hooks named a process; another of its type started since in the same shell names its
// own and stops: its exit leaves the first one stopped.
it.skipIf(process.platform === 'win32')(
  'keeps the earlier stop when a later agent of the same type names its process, stops and exits',
  async () => {
    let reported: AgentProcessIdentity | null = null
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    await stopAgent(host, handle)
    const later = await stoppedAgentProcess()
    reported = later.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    later.child.kill('SIGKILL')
    await once(later.child, 'exit')
    host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF), later.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  }
)

// The stop dates from its mark's arrival: an agent started while the foreground read held that mark is a later job.
it.skipIf(process.platform !== 'linux')(
  'keeps the earlier stop when a later agent started while its finish mark was held',
  async () => {
    let reported: AgentProcessIdentity | null = null
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1,
      providerSession: { key: 'session_id', id: 'session-1' }
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    let releaseRead: (front: 'unknown') => void = () => {}
    const heldRead = new Promise<'unknown'>((resolve) => (releaseRead = resolve))
    vi.spyOn(host.parts.agents, 'launchedAgentHostProvesAgent').mockReturnValue(true)
    vi.spyOn(host.parts.agents, 'readCommandMarkForeground').mockReturnValue(heldRead)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 1)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
    const later = await stoppedAgentProcess()
    await vi.waitFor(() =>
      expect(agentProcessStartedBefore(later.identity, stopMomentNow())).toBe(true)
    )
    releaseRead('unknown')
    await vi.waitFor(async () =>
      expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    )
    reported = later.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    later.child.kill('SIGKILL')
    await once(later.child, 'exit')
    host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF), later.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  }
)

// A second agent of the type, started in the background before the first stops, then brought in front: with no
// conversation naming both, start order alone does not make its stop the first one's.
it.skipIf(process.platform !== 'linux')(
  'keeps the earlier stop when an agent started before it stops and exits with no conversation named',
  async () => {
    let reported: AgentProcessIdentity | null = null
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    const earlier = await stoppedAgentProcess()
    await vi.waitFor(() =>
      expect(agentProcessStartedBefore(earlier.identity, stopMomentNow())).toBe(true)
    )
    await stopAgent(host, handle)
    reported = earlier.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    earlier.child.kill('SIGKILL')
    await once(earlier.child, 'exit')
    host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF), earlier.identity)
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  }
)

// Two unnamed stops of one agent: the name in front cannot tell which `fg %n` brought back, so neither hold ends on it.
it('keeps both holds when the agent is in front with two unnamed stops of it', async () => {
  const agentRow: AgentStatusIpcPayload = {
    paneKey: makePaneKey('tab-1', LEAF),
    tabId: 'tab-1',
    worktreeId: 'repo::/wt',
    connectionId: null,
    state: 'working',
    prompt: '',
    agentType: 'claude',
    receivedAt: 1,
    stateStartedAt: 1,
    providerSession: { key: 'session_id', id: 'session-1' }
  }
  const { host, handle } = await terminalViewPane([agentRow])
  const front = { name: 'bash', shell: true }
  foregroundOf(host, front)
  await stopAgent(host, handle)
  agentRow.providerSession = { key: 'session_id', id: 'session-2' }
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
  Object.assign(front, { name: 'claude', shell: false })
  host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 5)
  await new Promise((resolve) => setTimeout(resolve, 0))
  // The first conversation's end is proven; the second one's job may still be stopped.
  agentRow.providerSession = { key: 'session_id', id: 'session-1' }
  host.parts.workers.observeWorkerAgentExit(makePaneKey('tab-1', LEAF))
  expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  // The watchdog reads the holds too: the shell in front now is no exit of the pane's agent.
  Object.assign(front, { name: 'bash', shell: true })
  await expect(host.watchdogRead()).resolves.toBe('unknown')
})

// An unnamed stop and a later one naming its process: the name in front cannot tell which came back either.
it.skipIf(process.platform === 'win32')(
  'keeps the unnamed hold when a stopped agent that named its process is brought in front',
  async () => {
    let reported: AgentProcessIdentity | null = null
    const liveAgentRow: AgentStatusIpcPayload = {
      paneKey: makePaneKey('tab-1', LEAF),
      tabId: 'tab-1',
      worktreeId: 'repo::/wt',
      connectionId: null,
      state: 'working',
      prompt: '',
      agentType: 'claude',
      receivedAt: 1,
      stateStartedAt: 1
    }
    const { host, handle } = await terminalViewPane([liveAgentRow], () => reported)
    const front = { name: 'bash', shell: true }
    foregroundOf(host, front)
    await stopAgent(host, handle)
    const later = await stoppedAgentProcess()
    reported = later.identity
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 3)
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;D;148\x07', 4)
    later.child.kill('SIGCONT')
    inFront.add(later.identity.pid)
    Object.assign(front, { name: 'claude', shell: false })
    host.parts.ingestion.onPtyData(PTY, '\x1b]133;C\x07', 5)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
    // Its own hold has ended; the watchdog's retry must not take its name in front as the unnamed job back.
    await host.watchdogRead()
    expect((await host.parts.agents.getTerminalAgentStatus(handle)).suspended).toBe(true)
  }
)
