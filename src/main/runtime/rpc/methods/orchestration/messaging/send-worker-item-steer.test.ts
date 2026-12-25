import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { RpcDispatcher } from '../../../dispatcher'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from '../../../orchestration/callers/session.test-fixture'
import { memoryBotItemsRemote } from './bot-recipient.test-fixture'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const WORKER_SESSION_B = testOrcaSessionId('9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d')
const HOME_FOLDER_ID = 'folder-atlas'
const HOME_WORKSPACE = folderWorkspaceKey(HOME_FOLDER_ID)
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

const git = {
  path: '/work/tree-atlas',
  head: 'def456',
  branch: 'main',
  isBare: false,
  isMainWorktree: false
}

const worktree = {
  ...git,
  git,
  id: WORKSPACE_X,
  repoId: 'repo_atlas',
  parentWorktreeId: null,
  childWorktreeIds: [],
  lineage: null,
  displayName: 'Atlas worker workspace',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

describe('orchestration.send --to dispatch:<id> --item <n> for working vs finished workers', () => {
  let h: SessionCallerHarness
  let sendDispatcher: RpcDispatcher
  let items: BotItemsStore
  let runId: string
  let visible: Set<string>
  let itemA: { uid: string; number: number }
  let itemB: { uid: string; number: number }

  function setupWorker(options: {
    sessionId: string
    originRef?: string
    followUpOfDispatchId?: string
    completed?: boolean
  }) {
    const handle = mintStructuredWorkerHandle()
    const paneKey = mintStructuredWorkerPaneKey(options.sessionId)
    const processIncarnation = structuredWorkerProcessIncarnation(options.sessionId)
    h.records.set(options.sessionId, sessionRecord(options.sessionId))
    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: 'Handle queued work',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId(),
      ...(options.originRef ? { originRef: options.originRef } : {}),
      ...(options.followUpOfDispatchId ? { followUpOf: options.followUpOfDispatchId } : {})
    })
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation,
      hostScope: HOST_SCOPE,
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    h.db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(options.sessionId, dispatch.id)
    h.db.markWorkerDispatchReady(dispatch.id)
    visible.add(options.sessionId)
    if (options.completed) {
      h.db.settleWorkerReport({
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'Completed initial pass.'
      })
    }
    return { dispatchId: dispatch.id, taskId: task.id, handle, sessionId: options.sessionId }
  }

  function sendToDispatch(
    dispatchId: string,
    opts: { subject: string; body?: string; item?: string }
  ) {
    return sendDispatcher.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: ADDRESS_X,
          to: `dispatch:${dispatchId}`,
          subject: opts.subject,
          body: opts.body ?? 'Check the latest diff before finishing.',
          ...(opts.item !== undefined ? { item: opts.item } : {})
        },
        { sessionId: SESSION_X }
      )
    )
  }

  beforeEach(async () => {
    visible = new Set([SESSION_X])
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [...visible]
    }))
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, { location: { workspaceId: HOME_WORKSPACE } })
    )
    vi.spyOn(h.runtime.bots, 'assertEnabled').mockImplementation(() => {})
    vi.spyOn(h.runtime.bots, 'list').mockReturnValue([
      makeTestBot({
        id: 'agent_atlas',
        name: 'Atlas',
        folderWorkspaceId: HOME_FOLDER_ID,
        chatSessionId: SESSION_X
      })
    ])

    items = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot', botId: 'agent_atlas', chatId: SESSION_X } as const
    const addedA = items.add(
      {
        ownerBotId: 'agent_atlas',
        chatId: SESSION_X,
        source: { kind: 'home', title: null },
        title: 'Ship pagination fix',
        status: 'working',
        links: []
      },
      actor
    )
    const addedB = items.add(
      {
        ownerBotId: 'agent_atlas',
        chatId: SESSION_X,
        source: { kind: 'home', title: null },
        title: 'Audit billing webhooks',
        status: 'working',
        links: []
      },
      actor
    )
    itemA = { uid: addedA.uid, number: items.get(addedA.uid)!.number }
    itemB = { uid: addedB.uid, number: items.get(addedB.uid)!.number }
    const remote = memoryBotItemsRemote(items)
    vi.spyOn(h.runtime.botItems, 'store').mockReturnValue(remote)
    vi.spyOn(h.runtime.botItems, 'existingStore').mockResolvedValue(remote)

    const surfaces: Pick<
      StructuredAgentSessionHost,
      'isSessionTabVisible' | 'revealSession' | 'send'
    > = {
      isSessionTabVisible: (sessionId) => visible.has(sessionId),
      revealSession: async (sessionId) => ({
        sessionId,
        workspaceId: WORKSPACE_X,
        agent: 'claude',
        readable: true
      }),
      send: async (_caller, request) => {
        const { clientOperationId } = request.envelope
        return {
          ok: true,
          replayed: false,
          fence: 7,
          cursor: { epoch: 'test', sequence: 1 },
          value: {
            clientMessageId: clientOperationId,
            submission: {
              clientMessageId: clientOperationId,
              fence: 7,
              payloadFingerprint: 'follow-up-task',
              dispatchState: 'accepted',
              providerItemId: 'turn-1',
              reason: null,
              submittedAt: 1,
              resolvedAt: 2
            }
          }
        }
      }
    }
    Object.assign(hostRef.current!, { captureAgentStartDestination: () => null }, surfaces)
    vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(worktree)
    vi.spyOn(h.runtime, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (input) => {
      visible.add(input.sessionId)
    })

    runId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_X, objective: 'Verify live item steer' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    sendDispatcher = new RpcDispatcher({
      runtime: h.runtime,
      methods: ORCHESTRATION_SEND_METHODS
    })
  })

  afterEach(() => {
    items.dispose()
    h.close()
    vi.restoreAllMocks()
  })

  it('delivers --item mid-turn like a plain send when the working worker is already on that item', async () => {
    const worker = setupWorker({
      sessionId: SESSION_Y,
      originRef: `bot-item:${itemA.uid}`
    })
    const notifySpy = vi.spyOn(h.runtime, 'notifyMessageArrived')

    const plainReceipt = resultOf(
      await sendToDispatch(worker.dispatchId, {
        subject: 'Plain mid-turn note',
        body: 'Keep existing API shape.'
      })
    )
    const sameItemReceipt = resultOf(
      await sendToDispatch(worker.dispatchId, {
        subject: 'Same-item mid-turn note',
        body: 'Also verify empty-page cursor.',
        item: String(itemA.number)
      })
    )

    expect(sameItemReceipt).not.toHaveProperty('delivery')
    expect(sameItemReceipt.message).toMatchObject({
      to_handle: `dispatch:${worker.dispatchId}`,
      subject: 'Same-item mid-turn note',
      body: 'Also verify empty-page cursor.'
    })
    expect(Object.keys(sameItemReceipt).sort()).toEqual(Object.keys(plainReceipt).sort())
    expect(h.db.getUnreadMessages(`dispatch:${worker.dispatchId}`).map((m) => m.subject)).toEqual([
      'Plain mid-turn note',
      'Same-item mid-turn note'
    ])
    expect(getFollowUpDispatch(h.db, worker.dispatchId)).toBeUndefined()
    expect(notifySpy).toHaveBeenCalledWith(`dispatch:${worker.dispatchId}`, 'status')
  })

  it('delivers --item mid-turn when the working worker is linked via item_links or earlier lineage', async () => {
    const earlier = setupWorker({
      sessionId: SESSION_Y,
      completed: true
    })
    items.linkStartedWorker(itemA.uid, earlier.dispatchId, {
      botId: 'agent_atlas',
      chatId: SESSION_X
    })
    const activeFollowUp = setupWorker({
      sessionId: WORKER_SESSION_B,
      followUpOfDispatchId: earlier.dispatchId
    })

    const viaActive = resultOf(
      await sendToDispatch(activeFollowUp.dispatchId, {
        subject: 'Steer via active follow-up',
        item: String(itemA.number)
      })
    )
    const viaEarlier = resultOf(
      await sendToDispatch(earlier.dispatchId, {
        subject: 'Steer via earlier dispatch',
        item: String(itemA.number)
      })
    )

    expect(viaActive.message).toMatchObject({
      to_handle: `dispatch:${activeFollowUp.dispatchId}`,
      subject: 'Steer via active follow-up'
    })
    expect(viaEarlier.message).toMatchObject({
      to_handle: `dispatch:${activeFollowUp.dispatchId}`,
      subject: 'Steer via earlier dispatch'
    })
    expect(
      h.db.getUnreadMessages(`dispatch:${activeFollowUp.dispatchId}`).map((m) => m.subject)
    ).toEqual(['Steer via active follow-up', 'Steer via earlier dispatch'])
  })

  it('still refuses --item while working for a different item, an unlinked worker, or a remote worker', async () => {
    const onItemA = setupWorker({
      sessionId: SESSION_Y,
      originRef: `bot-item:${itemA.uid}`
    })
    const unlinked = setupWorker({
      sessionId: WORKER_SESSION_B
    })
    const notifySpy = vi.spyOn(h.runtime, 'notifyMessageArrived')

    const differentItemRes = await sendToDispatch(onItemA.dispatchId, {
      subject: 'Wrong item work',
      item: String(itemB.number)
    })
    expect(differentItemRes.ok).toBe(false)
    if (!differentItemRes.ok) {
      expect(differentItemRes.error.code).toBe('invalid_argument')
      expect(differentItemRes.error.message).toContain('--item gives a finished worker')
      expect(differentItemRes.error.message).toContain(
        'Omit --item to message this running worker now.'
      )
    }

    const unlinkedRes = await sendToDispatch(unlinked.dispatchId, {
      subject: 'Unlinked worker work',
      item: String(itemA.number)
    })
    expect(unlinkedRes.ok).toBe(false)
    if (!unlinkedRes.ok) {
      expect(unlinkedRes.error.code).toBe('invalid_argument')
      expect(unlinkedRes.error.message).toContain('--item gives a finished worker')
      expect(unlinkedRes.error.message).toContain('Omit --item to message this running worker now.')
    }

    const remoteTask = h.db.createTask({ runId, spec: 'Remote worker task' })
    const { dispatch: remoteDispatch } = h.db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      taskId: remoteTask.id,
      startOptions: { agent: 'claude' },
      originRef: `bot-item:${itemA.uid}`,
      federation: {
        environmentId: 'env_peer_box',
        environmentName: 'peer-box',
        peerFingerprint: 'fp_peer_box',
        protocolVersion: 3
      }
    })
    const remoteRes = await sendToDispatch(remoteDispatch.id, {
      subject: 'Remote worker steer',
      item: String(itemA.number)
    })
    expect(remoteRes.ok).toBe(false)
    if (!remoteRes.ok) {
      expect(remoteRes.error.code).toBe('invalid_argument')
      expect(remoteRes.error.message).toContain('--item gives a finished worker')
      expect(remoteRes.error.message).not.toContain('Omit --item')
    }

    expect(h.db.getUnreadMessages(`dispatch:${onItemA.dispatchId}`)).toEqual([])
    expect(h.db.getUnreadMessages(`dispatch:${unlinked.dispatchId}`)).toEqual([])
    expect(h.db.getUnreadMessages(`dispatch:${remoteDispatch.id}`)).toEqual([])
    expect(notifySpy).not.toHaveBeenCalled()
  })

  it('keeps finished-worker --item follow-up and cross-item refusal unchanged', async () => {
    const finished = setupWorker({
      sessionId: SESSION_Y,
      originRef: `bot-item:${itemA.uid}`,
      completed: true
    })

    const crossItemRes = await sendToDispatch(finished.dispatchId, {
      subject: 'Follow-up for other item',
      item: String(itemB.number)
    })
    expect(crossItemRes.ok).toBe(false)
    if (!crossItemRes.ok) {
      expect(crossItemRes.error.code).toBe('invalid_argument')
      expect(crossItemRes.error.message).toContain('This worker has worked for another item')
    }
    expect(getFollowUpDispatch(h.db, finished.dispatchId)).toBeUndefined()

    const followUpReceipt = resultOf(
      await sendToDispatch(finished.dispatchId, {
        subject: 'Second pass on pagination',
        body: 'Add cursor boundary test.',
        item: String(itemA.number)
      })
    )
    expect(followUpReceipt.delivery).toBe('follow_up')
    expect(followUpReceipt.followUpOf).toBe(finished.dispatchId)
    const followUp = getFollowUpDispatch(h.db, finished.dispatchId)
    expect(followUp).toBeDefined()
    expect(followUp?.origin_ref).toBe(`bot-item:${itemA.uid}`)
  })
})
