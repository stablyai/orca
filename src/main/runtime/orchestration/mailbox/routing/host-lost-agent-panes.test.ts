import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkspaceSessionWriteListener } from '../../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { mailWakeObligation } from './mail-wake-obligation'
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
  capturedAt: 1,
  updatedAt: 1
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A restarted Orca whose terminal host lost the coordinator's process: its tab and note remain. */
async function workerMailsLostCoordinator(saved: SleepingAgentSessionRecord, rewrite = false) {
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
  it('resumes the coordinator in its own pane', async () => {
    expect(await workerMailsLostCoordinator(note)).toContainEqual([
      'repo::/workspace',
      paneKey,
      false
    ])
    // Mid-turn at the loss: the same wake; the agent's own resume decides how it goes on.
    expect(
      await workerMailsLostCoordinator({ ...note, origin: 'quit', state: 'working' })
    ).toContainEqual(['repo::/workspace', paneKey, false])
    expect(await workerMailsLostCoordinator(note, true)).toContainEqual([
      'repo::/workspace',
      paneKey,
      false
    ])
  })

  it('leaves a remote pane, whose process may still run on its host, as it is', async () => {
    expect(await workerMailsLostCoordinator({ ...note, connectionId: 'ssh-1' })).toEqual([])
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
})
