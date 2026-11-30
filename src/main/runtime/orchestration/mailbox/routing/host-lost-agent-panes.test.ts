import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import { isNativeLocalWorkspace } from './native-local-workspace'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { RepoHostTarget } from '../../../../../shared/repository/repo-host-identity'
import type { WorkspaceSessionWriteListener } from '../../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { mailWakeObligation } from './mail-wake-obligation'
import { HostLostAgentPanes } from './host-lost-agent-panes'
import {
  isLocalAgentResumeNote,
  targetedWakeResumesRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
const note: SleepingAgentSessionRecord = {
  paneKey,
  tabId: 'tab',
  worktreeId: 'repo::/workspace',
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'conversation' },
  prompt: '',
  state: 'done',
  origin: 'live',
  connectionId: null,
  capturedAt: 1,
  updatedAt: 1
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A restarted Orca whose terminal host lost the coordinator's process: its tab and note remain. */
async function workerMailsLostCoordinator(
  saved: SleepingAgentSessionRecord,
  rewrite = false,
  repoHost: Omit<RepoHostTarget, 'id'> = { connectionId: null }
) {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const db = new OrchestrationDb(':memory:')
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    sleepingAgentSessionsByPaneKey: { [paneKey]: saved }
  }
  const written: WorkspaceSessionWriteListener[] = []
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => ['local'],
      getRepoRegistrations: () => [{ id: 'repo', ...repoHost }],
      onWorkspaceSessionWritten: (listener) => {
        written.push(listener)
        return () => {}
      }
    })
  )
  const resume = vi.fn<NonNullable<RuntimeNotifier['resumeSleepingAgents']>>(async () => true)
  const members: Partial<RuntimeNotifier> = { resumeSleepingAgents: resume }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mail path calls only resumeSleepingAgents; every other member is a no-op.
  const notifier = new Proxy(members, {
    get: (_target, key) => (key === 'resumeSleepingAgents' ? resume : () => {})
  }) as RuntimeNotifier
  try {
    runtime.setOrchestrationDb(db)
    runtime.setNotifier(notifier)
    runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    const run = db.createRun({
      objective: 'Coordinate',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: paneKey
    })
    const mailbox = `run:${run.id}`
    db.insertMessage({ runId: run.id, from: 'worker', to: mailbox, subject: 'done' })
    runtime.deliverPendingMessagesForHandle(mailbox)
    if (rewrite) {
      // Another pane's update re-sends every note as a copy before the wake runs.
      session.sleepingAgentSessionsByPaneKey = { [paneKey]: { ...saved } }
      for (const listener of written) {
        listener(null)
      }
    }
    await vi.advanceTimersByTimeAsync(2_500)
    await settled()
    await settled()
    return resume.mock.calls.map((call) => call.slice(0, 3))
  } finally {
    runtime.setNotifier(null)
    db.close()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('mail to an agent its terminal host lost', () => {
  const resumed = ['repo::/workspace', paneKey, false]
  const resumes = workerMailsLostCoordinator

  it('resumes the coordinator in its own pane', async () => {
    expect(await resumes(note)).toContainEqual(resumed)
    // Mid-turn at the loss: the same wake; the agent's own resume decides how it goes on.
    expect(await resumes({ ...note, origin: 'quit', state: 'working' })).toContainEqual(resumed)
    expect(await resumes(note, true)).toContainEqual(resumed)
  })

  it('leaves a pane that may not be on this machine, whose process may still run, as it is', async () => {
    expect(await resumes({ ...note, connectionId: 'ssh-1' })).toEqual([])
    // An unstamped legacy note could be from any host.
    expect(await resumes({ ...note, connectionId: undefined })).toEqual([])
    // A WSL distro or a paired server's workspace keeps its own terminal host.
    expect(await resumes({ ...note, worktreeId: 'repo::\\\\wsl.localhost\\Ubuntu\\me' })).toEqual(
      []
    )
    expect(
      await resumes(note, false, { connectionId: null, executionHostId: 'runtime:wsl:Ubuntu' })
    ).toEqual([])
  })

  it('counts a workspace as this machine only by the host its routing resolves', () => {
    const group = (connectionId: string | null): ProjectGroup => ({
      id: 'group',
      name: 'group',
      parentPath: null,
      connectionId,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 0,
      updatedAt: 0
    })
    const folder = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: '/ws' })
    const store = (groupConnection: string | null, terminalWindowsShell = 'powershell.exe') =>
      partialRuntimeStore({
        getFolderWorkspace: () => folder,
        getProjectGroups: () => [group(groupConnection)],
        getRepoRegistrations: () => [{ id: 'repo', connectionId: null }],
        getSettings: () => ({ terminalWindowsShell, terminalWindowsWslDistro: 'Ubuntu' })
      })
    expect(isNativeLocalWorkspace(store(null), 'folder:ws')).toBe(true)
    // A folder inherits an SSH host from its project group.
    expect(isNativeLocalWorkspace(store('ssh-1'), 'folder:ws')).toBe(false)
    expect(isNativeLocalWorkspace(store(null), 'repo::/workspace')).toBe(true)
    expect(isNativeLocalWorkspace(store(null), 'repo::\\\\wsl$\\Ubuntu\\me')).toBe(false)
    // On Windows, a drive-path workspace whose terminals start in WSL runs in that distro.
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    try {
      expect(isNativeLocalWorkspace(store(null), 'repo::C:\\me\\repo')).toBe(true)
      expect(isNativeLocalWorkspace(store(null, 'wsl.exe'), 'repo::C:\\me\\repo')).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('only a local agent pane own resume note qualifies; Agent Sleep keeps its own path', () => {
    expect(isLocalAgentResumeNote(note)).toBe(true)
    expect(isLocalAgentResumeNote({ ...note, origin: 'worktree-sleep' })).toBe(false)
    // A wake aimed at the pane resumes an Agent Sleep or a local agent's own note; Workspace Sleep waits for its tab.
    expect(targetedWakeResumesRecord(note)).toBe(true)
    expect(targetedWakeResumesRecord({ ...note, connectionId: 'ssh-1' })).toBe(false)
    expect(targetedWakeResumesRecord({ ...note, origin: 'worktree-sleep' })).toBe(true)
    expect(
      targetedWakeResumesRecord({ ...note, origin: 'worktree-sleep', restoreOnTabOpenOnly: true })
    ).toBe(false)
    expect(mailWakeObligation(note)).toBeNull()
    expect(mailWakeObligation({ ...note, hostLost: true })).toBe('automatic')
  })

  it('leaves a pane in a workspace the person put to sleep for its workspace to wake', () => {
    const db = new OrchestrationDb(':memory:')
    const noted = (asleep: boolean) => {
      const recheck = vi.fn()
      const panes = new HostLostAgentPanes({
        db: () => db,
        note: () => note,
        runsProcess: () => false,
        store: () =>
          partialRuntimeStore({ getRepoRegistrations: () => [{ id: 'repo', connectionId: null }] }),
        asleep: () => asleep,
        owned: () => false,
        recheck
      })
      const run = db.createRun({
        objective: 'c',
        coordinatorHandle: 't',
        coordinatorPaneKey: paneKey
      })
      panes.noteOwner(`run:${run.id}`)
      return panes.has(paneKey)
    }
    try {
      expect(noted(false)).toBe(true)
      expect(noted(true)).toBe(false)
    } finally {
      db.close()
    }
  })
})
