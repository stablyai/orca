import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_CHATS_CLOSE_METHOD } from '../runtime/rpc/methods/bots-chats-close'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import type { TabPerson } from './team-share/teammate-rules'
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
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-close-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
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
    await r.host.setSessionTabVisibility(TASK_CHAT, true)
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
      await r.host.setSessionTabVisibility(id, true)
    }
    const automations: Automation[] = []
    const linked = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    /** What happens after the agent stopped, before its tab goes. */
    const beforeTabGoes: { run?: () => Promise<unknown> } = {}
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => bots, assertEnabled: () => {} },
      chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => {
        await beforeTabGoes.run?.()
        return { hostList: true }
      },
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      teammateOfTerminalHandle: (handle: string) =>
        handle === 'mate-terminal' ? { botId: 'bot-2100', accountId: 'acct-mate' } : null,
      listAutomations: () => automations,
      listAutomationRuns: () => [],
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (linked.has(id) ? { sessionId: id } : undefined)
      }),
      botItems: {
        itemWrites: new BotItemWriteRevisions(),
        existingStore: async () => asyncItemsRemote(store)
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
    return { r, d, store, bots, automations, linked, tabPeople, beforeTabGoes, close, place }
  }

  it('leaves every chat that is still needed open, and says why', async () => {
    const { r, d, store, automations, linked, tabPeople, close, place } = await setup()
    expect(await close([HOME])).toEqual(['It is a Home Chat.'])
    expect(await close([TASK_CHAT], TASK_CHAT)).toEqual(['It is the chat you are asking from.'])

    linked.add(TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual([
      'It answers a conversation in another app, such as Slack.'
    ])
    linked.clear()

    automations.push(makeAuto('auto', 'bot-2100', TASK_CHAT, false))
    expect(await close([TASK_CHAT])).toEqual(['An automation runs in it.'])
    automations.length = 0

    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(formatOrcaSessionAddress(TASK_CHAT), 'msg-open')
    expect(await close([TASK_CHAT])).toEqual([
      'It has running workers, unread mail or an unanswered request.'
    ])
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open'").run()

    // Read but unanswered: its sender still waits, so the chat stays until someone replies.
    const handoff = d.insertMessage({
      from: formatOrcaSessionAddress(OTHER_HOME),
      to: formatOrcaSessionAddress(TASK_CHAT),
      type: 'handoff',
      subject: 'Check the build'
    })
    d.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, purpose, from_bot_id, to_bot_id, depth, record)
         VALUES (?1, ?1, 'handoff', 'bot-other', 'bot-2100', 1, '{}')`
      )
      .run(handoff.id)
    expect(await close([TASK_CHAT])).toEqual([`It has unread mail (${handoff.id}).`])
    d.markAsRead([handoff.id], { kind: 'session', sessionId: TASK_CHAT })
    expect(await close([TASK_CHAT])).toEqual([
      `It has not answered handoff ${handoff.id} "Check the build" from "bot:Other Bot". Answer it from any of this bot's chats with orca orchestration reply --id ${handoff.id} --body '<outcome>'.`
    ])
    d.recordBotRequestOutcome(handoff.id, 'answered')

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

    vi.spyOn(d, 'listOpenBotHandoffs').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    expect(await close([TASK_CHAT, HOME])).toEqual([
      'Orca hit an error on it. Run the close again to see where it stands.',
      'It is a Home Chat.'
    ])

    // One that stays open does not hold up the others.
    expect(await close([HOME, `chat:${TASK_CHAT}`, TASK_CHAT])).toEqual([
      'It is a Home Chat.',
      'closed',
      'already-closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('keeps the tab of a chat that a message started again while it closed', async () => {
    const { r, beforeTabGoes, close, place } = await setup()
    beforeTabGoes.run = () => r.workingSend()
    expect(await close([TASK_CHAT])).toEqual(['It changed while it was being closed. Try again.'])
    expect(place(TASK_CHAT)).toBe('tab')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)
  })

  it.each([
    ['unloaded', false],
    ['loaded', true]
  ])('says it cannot tell yet about an %s chat a crash left without an answer', async (_, load) => {
    const { r, close, place } = await setup()
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    if (load) {
      await r.host.conversation(TASK_CHAT)
    }
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it.each([
    ['that left it unloaded', false],
    ['once it is loaded again', true]
  ])('closes a settled chat after a restart %s', async (_, load) => {
    const { r, close, place } = await setup()
    await r.host.close(TASK_CHAT, 'evict')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    if (load) {
      await r.host.conversation(TASK_CHAT)
    }
    expect(r.host.hasSession(TASK_CHAT)).toBe(load)
    expect(await close([TASK_CHAT])).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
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

  it('keeps a loaded chat whose cut turn a restart still offers to continue', async () => {
    const { r, close, place } = await setup()
    const send = await r.workingSend()
    await r.settleAccepted(send, 'working')
    await r.journal().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-working', ordinal: 1 },
      {
        kind: 'turn',
        turnId: 'turn-working',
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(send),
        state: 'running'
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await r.host.flushAllStreamedEvents({ trigger: 'quit' })
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    await r.host.conversation(TASK_CHAT)
    const capsule = r.host.collaboratorsForTests().deps.recoveryCapsule!
    const refusesToClose = async () => {
      expect(await close([TASK_CHAT])).toEqual([
        'Orca cannot tell yet whether it is working. Try again.'
      ])
      expect(place(TASK_CHAT)).toBe('tab')
      expect(r.host.hasSession(TASK_CHAT)).toBe(true)
    }

    await refusesToClose()
    expect(await r.restartOffers()).toMatchObject([{ sessionId: TASK_CHAT }])

    // Reserved: it waits for a start slot, and `list` no longer names it.
    expect(await capsule.beginResume([TASK_CHAT], 'continue', HOST_TEST_NOW)).toHaveLength(1)
    await refusesToClose()

    const failure = {
      sessionId: TASK_CHAT,
      failedAt: HOST_TEST_NOW,
      outcome: 'refused' as const,
      reason: 'agent_session_continuation_refused',
      latestPrompt: '',
      latestUserItemId: null
    }
    await capsule.failResume('continue', [failure], HOST_TEST_NOW)
    await refusesToClose()
    expect(await capsule.listFailed(HOST_TEST_NOW)).toHaveLength(1)
  })

  it("closes another of the owner's bots' chats, and never across to or from a teammate", async () => {
    const { r, d, bots, close, place } = await setup()
    d.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(MATE_CHAT, true)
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
})
