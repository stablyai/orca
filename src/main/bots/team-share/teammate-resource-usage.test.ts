// A teammate's terminal and chat running in a shared agent's Home show in the owner's Resource Manager
// as their own group, named by their share row: the owner's rows, Agents figure and app usage stay
// exactly as they were, the totals grow by the teammate's alone, and no `person:` key leaves main.
// Through the real runtime, record store, boot hydration and collector; only the host's process sweep
// and surviving daemon session inventory are fixed.
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import type { MemorySnapshot } from '../../../shared/diagnostics/process-stats-types'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { mintServePtySessionId } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { collectMemorySnapshot } from '../../memory/collector'
import { buildProcessIndex, type ProcRow } from '../../memory/process-index'
import { partitionRegisteredPtys, registerPty, unregisterPty } from '../../memory/pty-registry'
import { hydrateLocalPtyRegistryAtBoot } from '../../memory/hydrate-local-pty-registry'
import { noteAgentProcessChat, registerAgentProcess } from '../../memory/agent-process-registry'
import { ptyIdOfKillTarget } from '../../memory/teammate-resource-usage'
import { toPairedMemoryReply } from '../../memory/memory-snapshot-paired-reply'
import {
  disconnectDaemon,
  installDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../ipc/pty/provider/registry'
import { installPtySessionListingIpcHandler } from '../../ipc/pty/ipc/session-listing'
import {
  noopPtyIpcSurface,
  setPtyHostBindings,
  type PtyIpcSurface
} from '../../ipc/pty/pty-host-bindings'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { C, O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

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
vi.mock('../../memory/host-pty-health', () => ({
  collectHostPtyHealth: async () => ({ limit: 4096, used: 32, orcaOwned: 0 })
}))

const priorProvider = getLocalPtyProvider()
const releases: (() => void)[] = []
afterEach(async () => {
  releases.splice(0).forEach((release) => release())
  rows.length = 0
  await disconnectDaemon()
  setLocalPtyProvider(priorProvider)
  setPtyHostBindings({})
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

const PsRows = z.object({
  worktrees: z.array(z.looseObject({ worktreeId: z.string(), liveTerminalCount: z.number() }))
})
const Listed = z.object({
  terminals: z.array(z.looseObject({ ptyId: z.string().nullable() }))
})

const sessionInfo = (sessionId: string, pid: number): SessionInfo => ({
  sessionId,
  state: 'running',
  shellState: 'ready',
  isAlive: true,
  pid,
  cwd: root,
  cols: 80,
  rows: 24,
  createdAt: 1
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
  const matesRecord = r.runtime['ptysById'].get(mates.ptyId)!
  matesRecord.title = 'zsh'
  const matesWorkspace = matesRecord.worktreeId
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
      sessions: [
        expect.objectContaining({ paneKey: null, label: 'zsh', pid: 201, memory: 300 * MB })
      ],
      chats: [expect.objectContaining({ agentSessionId: C, memory: 400 * MB })]
    })
  ])
  expect(JSON.stringify(after)).not.toContain('person:')

  // Renaming the teammate's terminal updates its label in the Resource Manager (manualTitle over title).
  await r.call('mate-desk', 'terminal.rename', { terminal: mates.terminal, title: 'Build' })
  await chatTabCommandsSettled()
  const renamed = await collectMemorySnapshot(r.profile)
  expect(renamed.teammates![0].sessions[0].label).toBe('Build')

  // End resolves the row's opaque id to the teammate's terminal, and refuses unknown or ended handles.
  const handle = after.teammates![0].sessions[0].sessionId
  expect(ptyIdOfKillTarget(handle)).toBe(mates.ptyId)
  expect(() => ptyIdOfKillTarget('teammate-terminal:0')).toThrow()

  // `orca diagnostics memory` reads the paired reply: the teammate's usage is in it and its total.
  const reply = toPairedMemoryReply(after)
  const replyBefore = toPairedMemoryReply(before)
  expect(reply.teammates).toEqual(after.teammates)
  expect(reply.totalMemory - replyBefore.totalMemory).toBe(700 * MB)

  // Once the teammate's terminal exits, the next sample revokes its opaque handle.
  unregisterPty(mates.ptyId)
  const afterExit = await collectMemorySnapshot(r.profile)
  expect(afterExit.teammates![0].sessions).toEqual([])
  expect(() => ptyIdOfKillTarget(handle)).toThrow()
})

it('counts surviving teammate terminals after a host restart without changing the owner’s lists', async () => {
  if (hasAppEnvironment()) {
    vi.spyOn(getAppEnvironment(), 'getAppMetrics').mockReturnValue([])
  }
  const r = await rig()
  startTerminalsOnTheHost(r)
  const owners = await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()

  const remoteHome = r.profile.createFolderWorkspace({
    projectGroupId: r.groupId,
    folderPath: root,
    name: 'Remote home',
    connectionId: 'ssh-remote'
  })
  const survivingMatePtyId = mintServePtySessionId(
    personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE }),
    'surviving-local'
  )
  const remoteMatePtyId = mintServePtySessionId(
    personWorkspaceKey({ folderWorkspaceId: remoteHome.id, ...TEAMMATE }),
    'surviving-remote'
  )

  const daemonSessions: SessionInfo[] = [sessionInfo(owners.ptyId, 101)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration and pty:listSessions read only listSessions, listProcesses and disconnectOnly.
  const daemonAdapter = {
    listSessions: async () => [...daemonSessions],
    listProcesses: async () =>
      daemonSessions.map((session) => ({
        id: session.sessionId,
        cwd: session.cwd ?? root,
        title: ''
      })),
    disconnectOnly: async () => {}
  } as unknown as DaemonProvider
  installDaemonProvider(null, daemonAdapter)

  const handlers = new Map<string, Parameters<PtyIpcSurface['handle']>[1]>()
  setPtyHostBindings({
    ipc: {
      ...noopPtyIpcSurface,
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
  })
  installPtySessionListingIpcHandler({
    getLocalPtyProviderStartupPromise: () => undefined,
    ptyRecordOf: (ptyId) => r.runtime.ptyRecordOf(ptyId)
  })
  const ownerLists = async () =>
    JSON.stringify({
      sessions: z
        .array(z.looseObject({ id: z.string() }))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads no field of its event without a view admission.
        .parse(await handlers.get('pty:listSessions')!({} as IpcMainInvokeEvent, undefined))
        .map((session) => session.id),
      ps: PsRows.parse(await r.call('owner-desk', 'worktree.ps', {})).worktrees.find(
        (row) => row.worktreeId === r.workspace
      )?.liveTerminalCount,
      terminals: Listed.parse(
        await r.call('owner-desk', 'terminal.list', { worktree: `id:${r.workspace}` })
      ).terminals.map((row) => row.ptyId),
      ownerRegistry: partitionRegisteredPtys().owner.map((pty) => pty.ptyId),
      tabs: await r.ownerView()
    })

  rows.push(proc(101, 100 * MB), proc(201, 300 * MB, 5), proc(203, 500 * MB, 9))
  terminal(owners.ptyId, r.workspace, 101)
  const beforeSnapshot = await collectMemorySnapshot(r.profile)
  const beforeLists = await ownerLists()

  // Simulate a cold host restart: pty-registry starts empty while daemon sessions survived.
  unregisterPty(owners.ptyId)
  daemonSessions.push(sessionInfo(survivingMatePtyId, 201), sessionInfo(remoteMatePtyId, 203))
  releases.push(
    () => unregisterPty(owners.ptyId),
    () => unregisterPty(survivingMatePtyId),
    () => unregisterPty(remoteMatePtyId)
  )

  await hydrateLocalPtyRegistryAtBoot(r.profile)

  // Surviving local teammate terminal hydrates into teammates only; remote-home teammate is ignored.
  expect(partitionRegisteredPtys().owner.map((pty) => pty.ptyId)).toEqual([owners.ptyId])
  expect(partitionRegisteredPtys().teammates.map((pty) => pty.ptyId)).toEqual([survivingMatePtyId])
  expect(await ownerLists()).toBe(beforeLists)

  const afterSnapshot = await collectMemorySnapshot(r.profile)
  expect(ownerView(afterSnapshot)).toBe(ownerView(beforeSnapshot))
  expect(afterSnapshot.totalMemory - beforeSnapshot.totalMemory).toBe(300 * MB)
  expect(afterSnapshot.teammates).toEqual([
    expect.objectContaining({
      teammateId: 'usr_mate',
      name: 'Mate',
      cpu: 5,
      memory: 300 * MB,
      sessions: [expect.objectContaining({ paneKey: null, pid: 201, memory: 300 * MB })]
    })
  ])
  expect(JSON.stringify(afterSnapshot)).not.toContain('person:')
  expect(ptyIdOfKillTarget(afterSnapshot.teammates![0].sessions[0].sessionId)).toBe(
    survivingMatePtyId
  )

  // Diagnostics (`orca diagnostics memory`) also includes the surviving teammate terminal.
  const replyAfter = toPairedMemoryReply(afterSnapshot)
  const replyBefore = toPairedMemoryReply(beforeSnapshot)
  expect(replyAfter.teammates).toEqual(afterSnapshot.teammates)
  expect(replyAfter.totalMemory - replyBefore.totalMemory).toBe(300 * MB)

  // Switching team sharing off omits teammate rows from snapshots while keeping totals intact.
  delete process.env.ORCA_TEST_TEAM_SHARING
  const offSnapshot = await collectMemorySnapshot(r.profile)
  expect(offSnapshot.teammates).toBeUndefined()
  expect(toPairedMemoryReply(offSnapshot).teammates).toBeUndefined()
})
