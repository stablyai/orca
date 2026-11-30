// A teammate's terminal and chat running in a shared agent's Home show in the owner's Resource Manager
// as their own group, named by their share row: the owner's rows, Agents figure and app usage stay
// exactly as they were, the totals grow by the teammate's alone, and no `person:` key leaves main.
// Through the real runtime, record store and collector; only the host's process sweep is fixed.
import { afterEach, expect, it, vi } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import type { MemorySnapshot } from '../../../shared/diagnostics/process-stats-types'
import { collectMemorySnapshot } from '../../memory/collector'
import { buildProcessIndex, type ProcRow } from '../../memory/process-index'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { noteAgentProcessChat, registerAgentProcess } from '../../memory/agent-process-registry'
import { ptyIdOfKillTarget } from '../../memory/teammate-resource-usage'
import { toPairedMemoryReply } from '../../memory/memory-snapshot-paired-reply'
import { formatMemorySnapshot } from '../../../cli/diagnostics/memory-snapshot-format'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { C, O, rig, settleTeammateRig } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'

const rows: ProcRow[] = []
vi.mock('../../memory/host-process-index', () => ({
  enumerateHostProcesses: async () => buildProcessIndex([...rows], null, 'rss')
}))
vi.mock('../../memory/host-memory', () => ({
  collectHostMemory: async () => ({
    totalMemory: 64e9,
    freeMemory: 32e9,
    availableMemory: 32e9,
    availableMemorySource: 'free-memory',
    usedMemory: 32e9,
    memoryUsagePercent: 50,
    cpuCoreCount: 8,
    loadAverage1m: 1
  })
}))

const releases: (() => void)[] = []
afterEach(async () => {
  releases.splice(0).forEach((release) => release())
  rows.length = 0
  await settleTeammateRig()
})

const MB = 1024 * 1024
const proc = (pid: number, memory: number, cpu = 1): ProcRow => ({ pid, ppid: 1, cpu, memory })

function terminal(ptyId: string, worktreeId: string, pid: number): void {
  registerPty({ ptyId, worktreeId, sessionId: ptyId, paneKey: null, pid })
  releases.push(() => unregisterPty(ptyId))
}

function chatProcess(pid: number, sessionId: string): void {
  releases.push(registerAgentProcess(pid))
  noteAgentProcessChat(pid, sessionId)
}

/** What the owner's own panel reads of a sample: rows (without their running history), the Agents
 *  figure and the app's usage. */
const ownerView = (snapshot: MemorySnapshot) =>
  JSON.stringify({
    worktrees: snapshot.worktrees.map(({ history: _history, ...row }) => row),
    agentProcesses: snapshot.agentProcesses,
    app: { ...snapshot.app, history: [] }
  })

it('groups a teammate’s terminal and chat under their name, leaving the owner’s sample as it was', async () => {
  if (hasAppEnvironment()) {
    vi.spyOn(getAppEnvironment(), 'getAppMetrics').mockReturnValue([])
  }
  const r = await rig()
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  rows.push(proc(101, 100 * MB), proc(102, 200 * MB))
  terminal(owners.ptyId, r.workspace, 101)
  chatProcess(102, O)
  const before = await collectMemorySnapshot(r.profile)
  expect(before).not.toHaveProperty('teammates')

  const mates = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const matesWorkspace = r.runtime['ptysById'].get(mates.ptyId)!.worktreeId
  rows.push(proc(201, 300 * MB, 5), proc(202, 400 * MB, 7))
  terminal(mates.ptyId, matesWorkspace, 201)
  chatProcess(202, C)
  const after = await collectMemorySnapshot(r.profile)

  expect(ownerView(after)).toBe(ownerView(before))
  expect(after.totalMemory - before.totalMemory).toBe(700 * MB)
  expect(after.teammates).toEqual([
    expect.objectContaining({
      teammateId: 'usr_mate',
      name: 'Mate',
      cpu: 12,
      memory: 700 * MB,
      sessions: [expect.objectContaining({ paneKey: null, pid: 201, memory: 300 * MB })],
      chats: [expect.objectContaining({ agentSessionId: C, memory: 400 * MB })]
    })
  ])
  expect(JSON.stringify(after)).not.toContain('person:')
  // End resolves the row's opaque id to the teammate's terminal, and nothing else.
  expect(ptyIdOfKillTarget(after.teammates![0].sessions[0].sessionId)).toBe(mates.ptyId)
  expect(() => ptyIdOfKillTarget('teammate-terminal:0')).toThrow()

  // `orca diagnostics memory` reads the paired reply: the teammate's usage is in it and its total.
  const reply = toPairedMemoryReply(after)
  const replyBefore = toPairedMemoryReply(before)
  expect(reply.teammates).toEqual(after.teammates)
  expect(reply.totalMemory - replyBefore.totalMemory).toBe(700 * MB)
  expect(formatMemorySnapshot(reply)).toContain('- Mate  700 MB')
})
