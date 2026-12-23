import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../../bots/bot-items-store'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
import { memoryBotItemsRemote } from '../../methods/orchestration/messaging/bot-recipient.test-fixture'
import { structuredMailboxCustody } from '../../../orchestration/mailbox/routing/structured-session-mail-target'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerCustody } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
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
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

describe('structured worker release and coordinator mail', () => {
  let h: SessionCallerHarness
  let visible: string[]

  beforeEach(() => {
    visible = [SESSION_X, SESSION_Y]
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: visible
    }))
  })

  afterEach(() => {
    h.close()
    vi.restoreAllMocks()
  })

  const runCreate = async (sessionId: string) =>
    idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { objective: 'coordinate' },
            { sessionId }
          )
        )
      ).run
    )

  /** SESSION_Y finishes a Task as a structured worker that SESSION_X dispatched. */
  async function finishStructuredWorker(originRef?: string) {
    const handle = mintStructuredWorkerHandle()
    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: 'earlier work',
      originRef,
      taskRunId: await runCreate(SESSION_X),
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId()
    })
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: mintStructuredWorkerPaneKey(SESSION_Y),
      processIncarnation: structuredWorkerProcessIncarnation(SESSION_Y),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    h.db.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })
    return { handle, dispatchId: dispatch.id, taskId: task.id }
  }

  it('refuses both ways to reuse a released worker across items and gives safe next commands', async ({
    onTestFinished
  }) => {
    const items = BotItemsStore.open(':memory:')
    onTestFinished(() => items.dispose())
    Object.assign(hostRef.current!, { captureAgentStartDestination: () => null })
    vi.spyOn(h.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    const bot = makeTestBot({ chatSessionId: SESSION_X })
    vi.spyOn(h.runtime.bots, 'list').mockReturnValue([bot])
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, {
        location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
      })
    )
    vi.spyOn(h.runtime, 'showManagedTerminalWorkspace')
    vi.mocked(h.runtime.showManagedTerminalWorkspace, { partial: true }).mockResolvedValue({
      id: WORKSPACE_X,
      repoId: 'repo_1'
    })
    const addItem = (title: string) =>
      items.add(
        {
          ownerBotId: bot.id,
          chatId: SESSION_X,
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        { kind: 'bot', botId: bot.id, chatId: SESSION_X }
      ).uid
    const first = addItem('First')
    const second = addItem('Second')
    const { handle, dispatchId, taskId } = await finishStructuredWorker(`bot-item:${first}`)
    h.db.settleWorkerTerminalRelease(h.db.requestWorkerTerminalRelease(dispatchId).resource!.id)
    visible = [SESSION_X]
    h.records.set(
      SESSION_Y,
      sessionRecord(SESSION_Y, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )

    const refused = async (method: string, params: Record<string, unknown>, code: string) => {
      const reply = await h.dispatch(
        orchestrationRequest(method, { from: ADDRESS_X, ...params }, { sessionId: SESSION_X })
      )
      expect(reply).toMatchObject({ ok: false, error: { code, data: { effectsApplied: false } } })
      expect(h.db.db.prepare('SELECT id FROM tasks').all()).toEqual([{ id: taskId }])
      expect(h.db.db.prepare('SELECT id FROM dispatch_contexts').all()).toEqual([
        { id: dispatchId }
      ])
      expect(h.db.getWorkerDispatch(dispatchId)).toMatchObject({
        state: 'succeeded',
        stage: 'settled'
      })
      expect(h.db.getWorkerTerminalResourceByOwner(dispatchId)?.ownership_state).toBe('released')
      return !reply.ok && reply.error.message
    }
    const send = await refused(
      'orchestration.send',
      {
        to: `dispatch:${dispatchId}`,
        item: '2',
        type: 'handoff',
        subject: 'Next item'
      },
      'invalid_argument'
    )
    expect.soft(send).toContain('without --terminal')
    expect
      .soft(send)
      .toContain(`orchestration worker-start --item 2 --worktree id:${WORKSPACE_X} --agent claude`)

    for (const worktree of [undefined, `id:${WORKSPACE_X}`]) {
      const start = await refused(
        'orchestration.workerStart',
        {
          terminal: handle,
          worktree,
          origin: 'bot-item:2',
          spec: 'Next item'
        },
        'session_caller_not_live'
      )
      expect.soft(start).toContain(`--terminal ${handle}`)
      expect.soft(start).toContain('without --terminal')
      expect
        .soft(start)
        .toContain(
          `orchestration worker-start --item ${second} --worktree id:${WORKSPACE_X} --agent claude`
        )
      expect.soft(start).toContain(`orchestration send --to dispatch:${dispatchId}`)
    }
  })

  it('routes Run mail to a reopened released worker chat that coordinates it', async () => {
    // SESSION_Y finished a Task as a structured worker, then orchestration released it.
    const { dispatchId } = await finishStructuredWorker()
    h.db.settleWorkerTerminalRelease(h.db.requestWorkerTerminalRelease(dispatchId).resource!.id)

    const runId = await runCreate(SESSION_Y)

    expect(structuredMailboxCustody(`run:${runId}`, h.db)).toEqual({
      sessionId: SESSION_Y,
      dispatchId: null
    })
  })

  it('keeps a worker coordinator orchestration has not released but no longer holds elsewhere', async () => {
    const { handle } = await finishStructuredWorker()
    const runId = await runCreate(SESSION_Y)
    h.records.set(SESSION_Y, sessionRecord(SESSION_Y, { lease: { claimStatus: 'conflicted' } }))
    expect(structuredWorkerCustody(handle, h.db)).toBe('elsewhere')

    expect(structuredMailboxCustody(`run:${runId}`, h.db)).toBe('elsewhere')
  })
})
