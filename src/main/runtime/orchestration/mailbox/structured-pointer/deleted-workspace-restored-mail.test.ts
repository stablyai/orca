import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { dispatchRejectedByTransientStartFailure } from '../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import { codexProviderProbeCwd } from '../../../../codex/structured/session-lifecycle/codex-provider-session-rename'
import { resolveHiddenProbeCwd } from '../../../../lib/hidden-probe-cwd'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveAgentSessionLaunchDirectory } from '../../../agent-session/launch/agent-session-launch-directory'
import { workspaceRecordGone } from '../../../workspaces/catalog/workspace-record-gone'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { canResumeEvictedIdleChat, mailStartBlock } from './restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const WORKTREE = 'repo-1::/work/feature'
const dbs: OrchestrationDb[] = []

afterEach(() => {
  vi.useRealTimers()
  dbs.splice(0).forEach((db) => db.close())
})

const store = (
  repos: { id: string; kind?: string }[],
  meta: Record<string, object>,
  hostMeta: Record<string, object> = {}
) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: serves every store read the lookup makes.
  ({
    getRepos: () => repos,
    getFolderWorkspace: () => undefined,
    getAllWorktreeMeta: () => meta,
    getAllWorktreeMetaForHost: () => hostMeta,
    getWorktreeMeta: (id: string) => meta[id],
    getWorktreeMetaForHost: (id: string) => meta[id]
  }) as never

it('a removed workspace fails its chat start finally; an unreachable one fails as itself', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only location and launchDirectory.
  const record = {
    sessionId: SESSION,
    location: { workspaceId: WORKTREE, workspaceKind: 'git-worktree', executionHostId: 'local' }
  } as unknown as AgentSessionRecord
  const launch = (
    error: Error,
    catalog: ReturnType<typeof store>,
    chat: AgentSessionRecord,
    probe = false
  ) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the host's isWorkspaceGone.
    setStructuredAgentSessionHost({
      deps: {
        isWorkspaceGone: (id: string, host: ExecutionHostId) =>
          workspaceRecordGone(catalog, id, host)
      }
    } as never)
    const deps = {
      store: { pinLaunchDirectory: async () => record },
      resolveLaunchArgs: () => [],
      resolveWorkspacePath: async () => {
        throw error
      }
    }
    const directory = probe
      ? codexProviderProbeCwd(chat, deps)
      : resolveAgentSessionLaunchDirectory(deps, chat)
    return directory.finally(() => setStructuredAgentSessionHost(null))
  }
  const removed = store([{ id: 'repo-1' }], {})
  const notFound = new Error('selector_not_found')
  // A failed scan can miss a live twin-host checkout; that stays the retryable error it was.
  const twins = store([{ id: 'repo-1' }, { id: 'repo-1' }], {})
  const offline = new Error('folder_workspace_path_unavailable:/remote/feature')
  const pinned = { ...record, launchDirectory: '/work/feature/api' }
  for (const chat of [record, pinned]) {
    await expect(launch(notFound, removed, chat)).rejects.toMatchObject({
      reason: 'launchFolderMissing'
    })
    await expect(launch(notFound, twins, chat)).rejects.toBe(notFound)
    await expect(launch(offline, removed, chat)).rejects.toBe(offline)
  }
  await expect(launch(notFound, removed, pinned, true)).resolves.toEqual({
    cwd: resolveHiddenProbeCwd(),
    workspaceCwd: null
  })
  await expect(launch(notFound, twins, pinned, true)).rejects.toBe(notFound)
  expect(
    dispatchRejectedByTransientStartFailure({
      dispatchState: 'rejected',
      reason: null,
      rejection: { kind: 'launchFolderMissing' }
    })
  ).toBe(false)
})

function goneChatMailbox({ rejectStart = false } = {}) {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const run = db.createRun({
    objective: 'gone',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const mailbox = `run:${run.id}`
  const send = (type?: 'escalation') =>
    db.insertMessage({ runId: run.id, from: 'w', to: mailbox, subject: 's', body: 'b', type })
  const offered: string[] = []
  const state = { sends: 0, gone: false, escalations: vi.fn(), offered }
  const observation = {
    epoch: '',
    state: rejectStart
      ? { kind: 'rejected', cancelled: false, recovered: false, retryable: false }
      : { kind: 'accepted' },
    body: null,
    withdrawal: 'unknown'
  } satisfies JournalMailObservation
  // A new delivery over the same database is what a restart sees.
  const startDelivery = () =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) => {
        const owner = currentRunCoordinatorOrcaSessionId(db.getRun(handle.slice(4))!)
        return owner ? { sessionId: owner, dispatchId: null } : null
      },
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Worker', agent: null }),
      escalationAdmission: state.escalations,
      startRetryDelaysMs: [50, 100],
      host: {
        send: async (input) => {
          state.sends += 1
          for (const message of orchestrationMailNotice(input.body.from)?.messages ?? []) {
            offered.push(message.messageId)
          }
          input.admitted?.()
          return { kind: 'sent', state: observation.state.kind }
        },
        chatGone: () => state.gone,
        observe: async () => observation.state,
        observeMail: async () => observation,
        wakeQueue: () => {},
        withdraw: async () => observation.state,
        currentFence: () => 1,
        watchJournal: () => () => {}
      }
    })
  const pass = async (delivery = startDelivery()) => {
    delivery.deliverForHandle(mailbox)
    await delivery.afterPass(mailbox, async () => undefined)
    await Promise.resolve()
    await delivery.afterPass(mailbox, async () => undefined)
  }
  return { db, send, state, startDelivery, pass }
}

it('mail for a chat whose workspace is gone is parked before any send, escalations included', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const { db, send, state, startDelivery, pass } = goneChatMailbox()
  state.gone = true
  const mail = [send(), send('escalation')]
  await pass()
  await vi.advanceTimersByTimeAsync(600_000)
  await pass()
  expect(state.sends).toBe(0)
  expect(state.escalations).not.toHaveBeenCalled()
  expect(mail.map((m) => db.getMessageById(m.id)!.read)).toEqual([0, 0])
  // An escalation retry armed before the workspace went stops instead of re-arming every 30 s.
  const target = { sessionId: SESSION, dispatchId: null }
  expect(await startDelivery().retryEscalation(db, db.getMessageById(mail[1]!.id)!, target)).toBe(
    false
  )
  // The same mail still goes to a chat that can run.
  state.gone = false
  await pass()
  expect(state.offered).toEqual(mail.map((message) => message.id))
})

it('a send rejected for a removed workspace is not retried, nor sent again after a restart', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const { db, send, state, startDelivery, pass } = goneChatMailbox({ rejectStart: true })
  const message = send()
  const first = startDelivery()
  await pass(first)
  expect(state.sends).toBe(1)
  // Past every retry delay, then again after a restart: a retryable rejection would send twice more.
  await vi.advanceTimersByTimeAsync(10_000)
  await pass(first)
  await pass()
  expect(state.sends).toBe(1)
  expect(db.getMessageById(message.id)!.read).toBe(0)
})

it('restart resumes an idle-evicted chat only while its workspace exists', () => {
  const live = store([{ id: 'repo-1' }], { [WORKTREE]: {} })
  const ssh = toSshExecutionHostId('box')
  const sshOffline = store([{ id: 'repo-1', kind: 'git' }], { [WORKTREE]: { hostId: ssh } })
  expect(workspaceRecordGone(live, WORKTREE, 'local')).toBe(false)
  expect(workspaceRecordGone(sshOffline, WORKTREE, ssh)).toBe(false)
  expect(workspaceRecordGone(store([{ id: 'repo-1' }], {}), WORKTREE, 'local')).toBe(true)
  expect(workspaceRecordGone(store([], {}), WORKTREE, 'local')).toBe(true)
  expect(workspaceRecordGone(store([], {}), 'folder:gone', 'local')).toBe(true)
  // Twin-host repos don't stamp every checkout; a path-spelling variant still has its metadata.
  const twins = store([{ id: 'repo-1' }, { id: 'repo-1' }], {})
  expect(workspaceRecordGone(twins, WORKTREE, 'local')).toBe(false)
  const variant = store([{ id: 'repo-1' }], { 'repo-1::/work/feature/': {} })
  expect(workspaceRecordGone(variant, WORKTREE, 'local')).toBe(false)
  // A twin host's removal can leave the survivor's metadata only under its host identity aliases.
  const aliasOnly = store([{ id: 'repo-1' }], {}, { 'repo-1::/work/feature/': {} })
  expect(workspaceRecordGone(aliasOnly, WORKTREE, 'local')).toBe(false)

  const chat = (catalog: ReturnType<typeof store>) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: serves every host member the gate reads.
    ({
      deps: {
        store: {
          getRecord: () => ({
            lease: { claimStatus: 'released', deathEvidence: { evictedIdle: true } },
            location: { workspaceId: WORKTREE, executionHostId: 'local' }
          }),
          isSessionExplicitlyClosed: () => false
        },
        isWorkspaceGone: (id: string, host: ExecutionHostId) =>
          workspaceRecordGone(catalog, id, host)
      }
    }) as never
  expect(canResumeEvictedIdleChat(chat(live), SESSION, `run:r`)).toBe(true)
  expect(canResumeEvictedIdleChat(chat(store([{ id: 'repo-1' }], {})), SESSION, `run:r`)).toBe(
    false
  )
  // Ordinary delivery (a restart's repoint of undelivered mail) must not start a removed workspace's chat.
  expect(mailStartBlock(chat(live), SESSION, 'structworker_w')).toBeNull()
  expect(mailStartBlock(chat(store([{ id: 'repo-1' }], {})), SESSION, 'structworker_w')).toBe(
    'launchFolderMissing'
  )
  expect(mailStartBlock(chat(store([], {})), SESSION)).toBe('launchFolderMissing')
})
