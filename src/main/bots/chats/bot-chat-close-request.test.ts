import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { setWorkerStopTurnProven } from '../../runtime/orchestration/db/worker-dispatch/worker-stop-turn-proof'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_CHATS_CLOSE_METHOD } from '../../runtime/rpc/methods/bots/chats/chats-close'
import { BOT_WORK_METHODS } from '../../runtime/rpc/methods/bots/work/bots-work'
import { keepWorkerTerminalOpen } from '../../runtime/orchestration/db/worker-terminal/worker-terminal-user-keep'
import {
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { BotItemWriteRevisions } from '../items/bot-item-write-revisions'
import { BotItemsStore } from '../items/bot-items-store'
import type { TabPerson } from '../team-share/teammate-rules'
import {
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BOT_ACTOR,
  botLoc,
  HOME,
  makeAuto,
  makeBot,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const OTHER_HOME = testChatId(50)
const MATE_CHAT = testChatId(51)
const MATE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-mate',
  name: 'Mate',
  workspaceId: null,
  role: 'member'
}

describe('orca bot chats close', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    structuredWorkerIdentities.clear()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup(inMemoryDb = false) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-close-chat-'))
    const d = (db = new OrchestrationDb(inMemoryDb ? ':memory:' : join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      restartable: true,
      recoveryCapsule: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const other: Bot = {
      ...makeBot(OTHER_HOME),
      id: 'bot-other',
      name: 'Other Bot',
      folderWorkspaceId: 'fw-other'
    }
    const bots = [makeBot(HOME), other]
    for (const [id, location] of [
      [HOME, botLoc()],
      [OTHER_HOME, botLoc(folderWorkspaceKey('fw-other'))]
    ] as const) {
      expect(await attachChat(r.host, id, `thread-${id}`, location)).toMatchObject({ ok: true })
      await r.host.tabs.setSessionTabVisibility(id, true)
    }
    const automations: Automation[] = []
    const linked = new Set<string>()
    const pinned = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    /** What happens after the agent stopped, before its tab goes. */
    const beforeTabGoes: { run?: () => Promise<unknown> } = {}
    const runtime = asRuntime({
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          getExternalConversationSeam: () => ({
            linkForSession: (id: string) => (linked.has(id) ? { sessionId: id } : undefined)
          }),
          botItems: {
            itemWrites: new BotItemWriteRevisions(),
            existingStore: async () => asyncItemsRemote(store)
          },
          records: { list: () => bots, assertEnabled: () => {} }
        },
        records: {
          teammateOfTerminalHandle: (handle: string) =>
            handle === 'mate-terminal' ? { botId: 'bot-2100', accountId: 'acct-mate' } : null
        },
        host: {
          requireStore: () => ({
            getWorkspaceSession: () => ({
              unifiedTabs: {
                [botLoc().workspaceId]: [...pinned].map((entityId) => ({
                  contentType: 'agent-session',
                  entityId,
                  isPinned: true
                }))
              }
            })
          })
        },
        orchestration: {
          getExistingOrchestrationDb: () => d,
          getOrchestrationDb: () => d
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        chats: {
          chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
          chatTabPersonOf: () => 'owner' as const,
          captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
          currentLocalStructuredSessionPresentation: () => null,
          retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
          removeCapturedStructuredSessionSavedTabs: vi.fn()
        },
        tabClose: {
          closeChatTabs: async () => {
            await beforeTabGoes.run?.()
            return { hostList: true }
          }
        },
        commands: { automations: { list: () => automations, listRuns: () => [] } }
      }
    })
    /** Runs the command from `from` (else the owner's own terminal): each chat's status or reason. */
    const close = async (chatIds: string[], from?: OrcaSessionId, terminalHandle?: string) => {
      const { chats } = await BOT_CHATS_CLOSE_METHOD.handler(
        { bot: 'Finish Bot', chatIds, ...(from ? { callerSessionId: from } : {}) },
        asStub<RpcContext>({
          runtime,
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'host' },
          ...(terminalHandle ? { orchestrationCompatibilityEvidence: { terminalHandle } } : {})
        })
      )
      return chats.map((chat) => (chat.status === 'refused' ? chat.reason : chat.status))
    }
    const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    return {
      r,
      d,
      store,
      bots,
      automations,
      linked,
      pinned,
      tabPeople,
      beforeTabGoes,
      close,
      place
    }
  }

  it('leaves every chat that is still needed open, and says why', async () => {
    const { r, d, store, automations, tabPeople, close, place } = await setup()
    expect(await close([HOME])).toEqual(['It is a Home Chat.'])
    expect(await close([TASK_CHAT], TASK_CHAT)).toEqual(['It is the chat you are asking from.'])

    automations.push(makeAuto('auto', 'bot-2100', TASK_CHAT, false))
    expect(await close([TASK_CHAT])).toEqual(['An automation runs in it.'])
    automations.length = 0

    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(formatOrcaSessionAddress(TASK_CHAT), 'msg-open')
    expect(await close([TASK_CHAT])).toEqual([expect.stringContaining('an unfinished task')])
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open'").run()

    const item = addOpenItem(store, 'bot-2100', TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual(['It has open items.'])
    store.close(item, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

    tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-mate'])
    expect(await close([TASK_CHAT])).toEqual(['A teammate has it open.'])
    tabPeople.clear()

    const leave = await r.host.subscribe({ id: 'viewer', sessionId: TASK_CHAT, emit: () => {} })
    expect(await close([TASK_CHAT])).toEqual(['Someone is looking at it.'])
    leave()

    const turn = await r.workingSend()
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await r.settleAccepted(turn, 'done')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)
    expect(place(TASK_CHAT)).toBe('tab')

    // One that stays open does not hold up the others.
    expect(await close([HOME, `chat:${TASK_CHAT}`, TASK_CHAT])).toEqual([
      'It is a Home Chat.',
      'closed',
      'already-closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
  })

  function stoppingWorkerRun(d: OrchestrationDb) {
    const run = d.runs.createRun({
      objective: 'signup page',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const { dispatch } = d.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: d.tasks.createTask({ runId: run.id, spec: 'check the signup page' }).id,
      startOptions: {}
    })
    d.db.exec("UPDATE worker_dispatches SET state = 'ready'")
    d.workerStops.beginWorkerStop(dispatch.id, 'epoch')
    return { runId: run.id, dispatchId: dispatch.id }
  }
  const OWES = expect.stringContaining('an unfinished task')

  it('closes a chat whose worker is proven stopped, and Home takes its Run over', async () => {
    const { r, d, close } = await setup()
    const { runId, dispatchId } = stoppingWorkerRun(d)
    expect(await close([TASK_CHAT])).toEqual([OWES])
    d.workerStops.settleWorkerStop(dispatchId)

    // Its own turn hit a limit and continues once Orca has switched its account.
    vi.spyOn(r.host.usageLimitContinue, 'readCleanupUsageLimitWait').mockResolvedValueOnce(
      'waiting'
    )
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    expect(await close([TASK_CHAT])).toEqual(['closed'])
    expect(d.runs.getRun(runId)?.coordinator_orca_session_id).toBe(HOME)
  })

  it('leaves a chat open when its stopped worker may still finish its turn', async () => {
    const { d, close } = await setup()
    const { dispatchId } = stoppingWorkerRun(d)
    setWorkerStopTurnProven(d, dispatchId, false)
    d.workerStops.settleWorkerStop(dispatchId)
    expect(d.workerDispatches.getWorkerDispatch(dispatchId)?.state).toBe('abandoned')
    expect(await close([TASK_CHAT])).toEqual([OWES])
  })

  it('only closes the tab of a chat that answers another app, which still takes mail', async () => {
    const { r, linked, pinned, close, place } = await setup()
    linked.add(TASK_CHAT)
    const turn = await r.workingSend()
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    await r.settleAccepted(turn, 'done')

    const holds = vi.spyOn(r.host.deps.recoveryCapsule!, 'holds')
    holds.mockResolvedValueOnce(true)
    expect(await close([TASK_CHAT])).toEqual(['It has work to continue after a restart.'])
    holds.mockRejectedValueOnce(new Error('unreadable'))
    expect(await close([TASK_CHAT, HOME])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.',
      'It is a Home Chat.'
    ])
    let late: Awaited<ReturnType<typeof r.workingSend>> | undefined
    holds.mockImplementationOnce(async () => {
      late = await r.workingSend()
      return false
    })
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await r.settleAccepted(late!, 'done')
    pinned.add(TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual(['Its tab is pinned. Unpin it in Orca first.'])
    pinned.clear()
    expect(place(TASK_CHAT)).toBe('tab')

    expect(await close([TASK_CHAT, TASK_CHAT])).toEqual(['tab-closed', 'already-closed'])
    // Not 'closed': mail to a closed chat waits, so results for its next message would not arrive.
    expect(place(TASK_CHAT)).toBe('background')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)

    // Not loaded, but another owner still claims it.
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    await r.host.close(TASK_CHAT, 'evict')
    const settled = r.store.getConversation(TASK_CHAT)!
    vi.spyOn(r.store, 'getConversation').mockReturnValue({
      ...settled,
      ownerObservation: { ...settled.ownerObservation, claimStatus: 'live' }
    })
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it('leaves a loaded chat open when an owner claims it during the close read', async () => {
    const { r, close, place } = await setup()
    await r.host.close(TASK_CHAT, 'evict')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    await r.host.conversation(TASK_CHAT)
    const { reads } = r.host.collaboratorsForTests().sessions.get(TASK_CHAT)!.journal
    const readInput = reads.input
    vi.spyOn(reads, 'input').mockImplementationOnce(async (...args) => {
      const answer = await readInput(...args)
      const settled = r.store.getConversation(TASK_CHAT)!
      vi.spyOn(r.store, 'getConversation').mockReturnValue({
        ...settled,
        ownerObservation: { ...settled.ownerObservation, claimStatus: 'live' }
      })
      return answer
    })
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it("closes another of the owner's bots' chats, and never across to or from a teammate", async () => {
    const { r, d, bots, close, place } = await setup()
    d.botConversationActsFor.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(MATE_CHAT, true)
    bots[0] = {
      ...bots[0]!,
      shares: [
        {
          kind: 'account',
          shareId: 'share-mate',
          accountId: 'acct-mate',
          name: 'Mate',
          email: 'mate@example.com',
          addedAt: 1,
          acceptedAt: 2
        }
      ]
    }
    expect(await close([MATE_CHAT], OTHER_HOME)).toEqual(["It is a teammate's chat."])
    await expect(close([TASK_CHAT], MATE_CHAT)).rejects.toThrow("Only the owner's own bots")
    await expect(close([TASK_CHAT], OTHER_HOME, 'mate-terminal')).rejects.toThrow(
      "Only the owner's own bots"
    )
    expect(place(TASK_CHAT)).toBe('tab')
    expect(await close([TASK_CHAT], OTHER_HOME)).toEqual(['closed'])
  })

  it('closes a released structured worker tab in the bot folder via dispatch:<id> and reports openTab', async () => {
    const { r, d, bots, pinned, tabPeople, close, place } = await setup(true)
    const WORKER_CHAT = testChatId(60)
    const WORKER_HANDLE = 'structworker_11111111-1111-4111-8111-111111111111'
    const WORKER_PANE = mintStructuredWorkerPaneKey(WORKER_CHAT)
    const WORKER_INCARNATION = structuredWorkerProcessIncarnation(WORKER_CHAT)
    expect(await attachChat(r.host, WORKER_CHAT, 'thread-worker', botLoc())).toMatchObject({
      ok: true
    })
    await r.host.tabs.setSessionTabVisibility(WORKER_CHAT, true)
    const run = d.runs.createRun({
      objective: 'worker tab test',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME
    })
    const { dispatch: d1 } = d.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: HOME },
      maxDepth: 5,
      taskId: d.tasks.createTask({ runId: run.id, spec: 'step 1' }).id,
      startOptions: { agent: 'claude' }
    })
    d.db
      .prepare(
        "UPDATE worker_dispatches SET state = 'succeeded', agent_terminal_handle = ? WHERE dispatch_id = ?"
      )
      .run(WORKER_HANDLE, d1.id)
    d.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', assignee_handle = ?, assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?"
      )
      .run(WORKER_HANDLE, WORKER_CHAT, WORKER_INCARNATION, d1.id)
    const res = d.workerTerminals.createWorkerTerminalResourceStatement({
      dispatchId: d1.id,
      terminalHandle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      worktreeId: botLoc().workspaceId,
      processIncarnation: WORKER_INCARNATION,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      ownership: 'owned'
    })

    // Raw worker chat id stays refused.
    expect(await close([WORKER_CHAT], HOME)).toEqual(['It is a worker.'])

    // Follow-up d2 still running refuses as working; once settled, user_kept, unreleased and external/user-owned refuse.
    const { dispatch: d2 } = d.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: HOME },
      maxDepth: 5,
      taskId: d.tasks.createTask({ runId: run.id, spec: 'step 2' }).id,
      followUpOf: d1.id,
      startOptions: { agent: 'claude' }
    })
    d.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'dispatched', assignee_handle = ?, assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?"
      )
      .run(WORKER_HANDLE, WORKER_CHAT, WORKER_INCARNATION, d2.id)
    d.db
      .prepare('UPDATE worker_terminal_resources SET owner_dispatch_id = ? WHERE id = ?')
      .run(d2.id, res.id)
    expect(await close([`dispatch:${d1.id}`], HOME)).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(d2.id)

    expect(keepWorkerTerminalOpen(d, WORKER_PANE)).toBe(1)
    expect(await close([`dispatch:${d1.id}`], HOME)).toEqual([
      expect.stringContaining('The user chose Keep open')
    ])
    d.db
      .prepare(
        "UPDATE worker_terminal_resources SET release_state = 'not_requested', retained_reason = NULL WHERE id = ?"
      )
      .run(res.id)
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual([
      `It has not been released yet. Run: orca orchestration worker-release --dispatch ${d2.id}`
    ])
    d.db
      .prepare(
        "UPDATE worker_terminal_resources SET ownership_state = 'external', release_state = 'not_requested' WHERE id = ?"
      )
      .run(res.id)
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual(['It is a worker.'])
    d.db
      .prepare(
        "UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released' WHERE id = ?"
      )
      .run(res.id)

    // Unread worker mail, active child Run, pinned, teammate-held and viewed all refuse.
    d.messages.insertMessage({
      runId: run.id,
      from: 'system',
      to: WORKER_HANDLE,
      subject: 'unread',
      body: 'hi'
    })
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual([OWES])
    d.db.prepare('UPDATE messages SET read = 1 WHERE to_handle = ?').run(WORKER_HANDLE)

    const childRun = d.runs.createRun({
      objective: 'child work',
      coordinatorHandle: WORKER_HANDLE,
      coordinatorPaneKey: WORKER_PANE,
      coordinatorOrcaSessionId: WORKER_CHAT
    })
    d.dispatches.createDispatchContext({
      taskId: d.tasks.createTask({ runId: childRun.id, spec: 'child' }).id,
      assigneeHandle: 'term_child',
      creator: { kind: 'system' },
      maxDepth: 5
    })
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual([OWES])
    d.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?")
      .run(childRun.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(childRun.id)

    pinned.add(WORKER_CHAT)
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual([
      'Its tab is pinned. Unpin it in Orca first.'
    ])
    pinned.clear()

    tabPeople.set(WORKER_CHAT, ['owner', 'teammate:finish-bot:acct-mate'])
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual(['A teammate has it open.'])
    tabPeople.clear()

    const leave = await r.host.subscribe({ id: 'viewer', sessionId: WORKER_CHAT, emit: () => {} })
    expect(await close([`dispatch:${d2.id}`], HOME)).toEqual(['Someone is looking at it.'])
    leave()

    // Worker in its own git worktree: openTab omitted and dispatch close refuses with "It is a worker.".
    const WT_WS = 'worktree:repo-1::/tmp/wt-worker-1' as const
    const WT_CHAT = testChatId(61)
    const WT_HANDLE = 'structworker_22222222-2222-4222-8222-222222222222'
    expect(await attachChat(r.host, WT_CHAT, 'thread-wt-worker', botLoc(WT_WS))).toMatchObject({
      ok: true
    })
    await r.host.tabs.setSessionTabVisibility(WT_CHAT, true)
    const { dispatch: wtDisp } = d.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: HOME },
      maxDepth: 5,
      taskId: d.tasks.createTask({ runId: run.id, spec: 'worktree' }).id,
      startOptions: { agent: 'claude' }
    })
    d.db
      .prepare(
        "UPDATE worker_dispatches SET state = 'succeeded', agent_terminal_handle = ? WHERE dispatch_id = ?"
      )
      .run(WT_HANDLE, wtDisp.id)
    d.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', assignee_handle = ?, assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?"
      )
      .run(WT_HANDLE, WT_CHAT, structuredWorkerProcessIncarnation(WT_CHAT), wtDisp.id)
    const wtRes = d.workerTerminals.createWorkerTerminalResourceStatement({
      dispatchId: wtDisp.id,
      terminalHandle: WT_HANDLE,
      paneKey: mintStructuredWorkerPaneKey(WT_CHAT),
      worktreeId: WT_WS,
      processIncarnation: structuredWorkerProcessIncarnation(WT_CHAT),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      ownership: 'owned'
    })
    d.db
      .prepare(
        "UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released' WHERE id = ?"
      )
      .run(wtRes.id)
    expect(await close([`dispatch:${wtDisp.id}`], HOME)).toEqual(['It is a worker.'])

    const workListMethod = BOT_WORK_METHODS.find((m) => m.name === 'bots.work.list')!
    const listWork = () =>
      workListMethod.handler(
        { botId: bots[0]!.id },
        asStub<RpcContext>({
          runtime: asRuntime({
            parts: {
              bots: {
                records: { list: () => bots, assertEnabled: () => {} },
                botWork: {
                  list: async () =>
                    [d2.id, wtDisp.id].map((dispatchId, idx) => ({
                      id: `w-${idx}`,
                      title: `Worker ${idx}`,
                      agent: 'claude',
                      state: 'completed' as const,
                      dispatchId,
                      workspace: null,
                      server: null,
                      pr: null,
                      startedAt: 1,
                      source: { source: 'app' as const, title: 'Home' }
                    }))
                }
              },
              orchestration: { getExistingOrchestrationDb: () => d },
              chatHost: { ensureStructuredAgentSessionHost: async () => {} }
            }
          })
        })
      )
    expect((await listWork()).items.map((item) => item.openTab)).toEqual([true, undefined])
    expect(await close([`dispatch:${d2.id}`, `dispatch:${d2.id}`], HOME)).toEqual([
      'closed',
      'already-closed'
    ])
    expect(place(WORKER_CHAT)).toBe('closed')
    expect((await listWork()).items.map((item) => item.openTab)).toEqual([false, undefined])
  })
})
