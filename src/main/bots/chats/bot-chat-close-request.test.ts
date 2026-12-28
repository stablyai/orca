import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { normalizeFolderWorkspaces } from '#shared/folder-workspaces/folder-workspaces'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  addOpenItem,
  attachChat,
  BOT_ACTOR,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'
import {
  journalMessageTexts,
  MATE,
  MATE_CHAT,
  MATE_SHARE,
  OTHER_HOME,
  setupBotChatCloseFixture,
  SLACK_KEY,
  SLACK_LINK
} from './bot-chat-close-request.test-fixture'

describe('orca bot chats close', () => {
  let fixture: Awaited<ReturnType<typeof setupBotChatCloseFixture>> | undefined

  afterEach(async () => {
    await fixture?.dispose()
    fixture = undefined
  })

  async function setup() {
    fixture = await setupBotChatCloseFixture()
    return fixture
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
    bots[0] = { ...bots[0]!, shares: [MATE_SHARE] }
    expect(await close([MATE_CHAT], OTHER_HOME)).toEqual(["It is a teammate's chat."])
    await expect(close([TASK_CHAT], MATE_CHAT)).rejects.toThrow("Only the owner's own bots")
    await expect(close([TASK_CHAT], OTHER_HOME, 'mate-terminal')).rejects.toThrow(
      "Only the owner's own bots"
    )
    expect(place(TASK_CHAT)).toBe('tab')
    expect(await close([TASK_CHAT], OTHER_HOME)).toEqual(['closed'])
  })

  it('closes an idle owner connector side chat only with --allow-connector, preserves link/history, and reopens its tab once on a cold inbound delivery', async () => {
    const { r, d, publishedTabs, makeSeam, setLinks, getLinks, makeConnectorHost, close, place } =
      await setup()
    await r.store.backfillBackgroundSessions(() => false)
    setLinks([SLACK_LINK])
    const seam1 = makeSeam()

    const first = r.send('Prior audit question.')
    await first.result
    await eventually(async () =>
      expect(await journalMessageTexts(r.host, TASK_CHAT)).toContain('Prior audit question.')
    )
    await r.settleAccepted(first.id, 'turn-prior')

    expect(await close([TASK_CHAT])).toEqual([
      'It answers a conversation in another app, such as Slack.'
    ])
    const allow = { allowConnector: true }
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(r.store.isSessionExplicitlyClosed(TASK_CHAT)).toBe(true)
    expect(getLinks()).toMatchObject([{ externalId: SLACK_KEY.externalId, sessionId: TASK_CHAT }])
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['already-closed'])

    // Cold restart from disk preserves explicit closure without re-backfilling, then reopens once.
    seam1.dispose('connectors_disabled')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    expect(r.store.isSessionExplicitlyClosed(TASK_CHAT)).toBe(true)
    const seam2 = makeSeam()
    const connectorHost = makeConnectorHost()
    const deliveryId = 'reopen-delivery-1'
    const sendFollowUp = () =>
      seam2.send(connectorHost, SLACK_KEY, deliveryId, { text: 'Follow-up after close' })

    expect(await sendFollowUp()).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalMessageTexts(r.host, TASK_CHAT)).some((text) =>
          text.includes('Follow-up after close')
        )
      ).toBe(true)
    )

    expect(publishedTabs).toEqual([
      {
        person: 'owner',
        workspaceId: folderWorkspaceKey(HOME_FOLDER_ID),
        sessionId: TASK_CHAT,
        agent: 'codex',
        activate: false
      }
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    expect(getLinks()).toMatchObject([{ externalId: SLACK_KEY.externalId, sessionId: TASK_CHAT }])
    expect(
      d.mutationReceipts.getMutationReceipt(
        'connector:slack',
        JSON.stringify([SLACK_KEY.externalId, deliveryId])
      )?.state
    ).toBe('completed')

    const texts = await journalMessageTexts(r.host, TASK_CHAT)
    expect(texts.filter((text) => text.includes('Prior audit question.'))).toHaveLength(1)
    expect(texts.filter((text) => text.includes('Follow-up after close'))).toHaveLength(1)

    // Replaying the same receipt must neither duplicate the durable inbound message nor republish.
    expect(await sendFollowUp()).toEqual({ outcome: 'accepted' })
    expect(
      (await journalMessageTexts(r.host, TASK_CHAT)).filter((text) =>
        text.includes('Follow-up after close')
      )
    ).toHaveLength(1)
    expect(publishedTabs).toHaveLength(1)
    seam2.dispose('connectors_disabled')
  })

  it('refuses connector close when a reply row is enqueued after the empty outbox read, without blocking unrelated sessions', async () => {
    const { r, makeSeam, setLinks, close, place } = await setup()
    await r.store.backfillBackgroundSessions(() => false)
    setLinks([SLACK_LINK])
    const seam = makeSeam()
    const allow = { allowConnector: true }
    const baseReply = { account: 'acct-1', prose: 'Late answer', filledAt: 1_700_000_000_200 }

    const interceptOutboxReadOnce = (onEmptyRead: () => Promise<void>) => {
      const origFactory = r.store.connectorReplies.bind(r.store)
      let armed = true
      vi.spyOn(r.store, 'connectorReplies').mockImplementation(() => {
        const replies = origFactory()
        if (!armed) {
          return replies
        }
        const origRead = replies.read.bind(replies)
        vi.spyOn(replies, 'read').mockImplementation(async (sessionId?: string) => {
          const rows = await origRead(sessionId)
          if (armed && sessionId === TASK_CHAT && rows.length === 0) {
            armed = false
            await onEmptyRead()
          }
          return rows
        })
        return replies
      })
    }

    // 1) Enqueue into TASK_CHAT after the empty outbox read and before admitClose -> refused!
    interceptOutboxReadOnce(async () => {
      expect(
        await r.store.connectorReplies().enqueueFilled({
          ...baseReply,
          deliveryId: 'raced-own-reply',
          conversation: SLACK_KEY,
          sessionId: TASK_CHAT
        })
      ).toBe(true)
    })
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It changed while it was being closed. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    vi.restoreAllMocks()

    // 1b) L3: An already-existing filled unsent row before inspection also blocks opt-in close.
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    await r.store.connectorReplies().sent([{ account: 'acct-1', deliveryId: 'raced-own-reply' }])

    // 2) Enqueue into an unrelated session at the same barrier -> TASK_CHAT still closes cleanly.
    interceptOutboxReadOnce(async () => {
      expect(
        await r.store.connectorReplies().enqueueFilled({
          ...baseReply,
          deliveryId: 'raced-other-reply',
          conversation: { source: 'slack', externalId: 'T_OTHER:C_OTHER:2:U_BOT' },
          sessionId: OTHER_HOME
        })
      ).toBe(true)
    })
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    seam.dispose('connectors_disabled')
  })

  it('refuses cold connector close on an unskipped multi-question async prompt without mutating claims, and allows close after skip', async () => {
    const { r, makeSeam, setLinks, close, place } = await setup()
    await r.store.backfillBackgroundSessions(() => false)
    setLinks([SLACK_LINK])
    const seam = makeSeam()
    const allow = { allowConnector: true }

    const turn = await r.workingSend()
    await r.host
      .collaboratorsForTests()
      .sessions.get(TASK_CHAT)!
      .journal.appendItem(
        { provider: 'orca', clientMessageId: 'multi-ask-1' },
        {
          kind: 'message',
          role: 'assistant',
          blocks: [
            { type: 'text', text: 'Pick env and region' },
            {
              type: 'tool-call',
              name: CODEX_ASYNC_QUESTION_TOOL,
              callId: 'call-multi-ask-1',
              input: {
                questions: [
                  { title: 'Pick env', options: ['staging', 'prod'] },
                  { title: 'Pick region', options: ['us', 'eu'] }
                ]
              }
            }
          ]
        },
        {
          fence: r.store.getConversation(TASK_CHAT)!.currentFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    await r.settleAccepted(turn, 'turn-multi-ask')

    const point = await r.host.deps.journalDatabase!.readers.point({
      sessionId: TASK_CHAT,
      operation: {
        kind: 'status-state',
        currentFence: r.store.getConversation(TASK_CHAT)!.currentFence
      }
    })
    expect(point.kind).toBe('status-state')
    const askItemId =
      point.kind === 'status-state' ? point.status.summary.openAsyncQuestion?.itemId : undefined
    expect(askItemId).toBeTruthy()
    expect(
      point.kind === 'status-state' ? point.status.summary.openAsyncQuestion?.singlePick : true
    ).toBeUndefined()

    // Evict and cold-restart so the session is unloaded on disk.
    await r.host.close(TASK_CHAT, 'evict')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)
    const claimBefore = r.store.getConversation(TASK_CHAT)?.ownerObservation.claimStatus

    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    expect(r.store.getConversation(TASK_CHAT)?.ownerObservation.claimStatus).toBe(claimBefore)
    expect(place(TASK_CHAT)).toBe('tab')

    // Skipping the prompt clears the unanswered guard and allows opt-in close.
    await r.store.skipAsyncQuestions(TASK_CHAT, askItemId!)
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    seam.dispose('connectors_disabled')
  })

  it('refuses connector close on normalized corrupt links, partial/throwing stores, duplicate links, races, and teammate chats in a mixed batch', async () => {
    const {
      r,
      d,
      store,
      bots,
      itemWrites,
      makeSeam,
      setLinks,
      setFolderRecord,
      setStoreOverride,
      close,
      place
    } = await setup()
    await r.store.backfillBackgroundSessions(() => false)
    const seam = makeSeam()
    const allow = { allowConnector: true }

    // M6: Corrupt non-array externalConversations survives production profile normalization and fails closed.
    const [normalizedCorrupt] = normalizeFolderWorkspaces(
      [
        {
          id: HOME_FOLDER_ID,
          projectGroupId: 'pg-bot-home',
          projectId: 'proj-bot-home',
          name: 'Bot Home',
          folderPath: '/tmp/bot-home',
          externalConversations: 'corrupted'
        }
      ],
      []
    )
    expect(normalizedCorrupt?.externalConversationsUnreadable).toBe(true)
    setFolderRecord(normalizedCorrupt!)
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])

    // L2: Partial store inventory (missing folder enumeration) and throwing store getters isolate to per-ID refusal.
    setLinks([SLACK_LINK])
    setStoreOverride({ getRepos: () => [], getAllWorktreeMeta: () => ({}) })
    expect(await close([HOME, TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is a Home Chat.',
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    setStoreOverride({
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => {
        throw new Error('store_read_failed')
      }
    })
    expect(await close([HOME, TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is a Home Chat.',
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    setStoreOverride(undefined)

    // Duplicate physical link rows are refused as ambiguous.
    setLinks([SLACK_LINK, { ...SLACK_LINK }])
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is linked to more than one external conversation.'
    ])
    setLinks([SLACK_LINK])

    const { reads } = r.host.collaboratorsForTests().sessions.get(TASK_CHAT)!.journal
    const readInput = reads.input
    const raceDuringRead = (act: () => void) =>
      vi.spyOn(reads, 'input').mockImplementationOnce(async (...args) => {
        const answer = await readInput(...args)
        act()
        return answer
      })
    raceDuringRead(() => setLinks([{ ...SLACK_LINK, account: 'acct-relabeled' }]))
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It changed while it was being closed. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    setLinks([SLACK_LINK])

    let racedItemUid = ''
    raceDuringRead(() => {
      racedItemUid = addOpenItem(store, 'bot-2100', TASK_CHAT)
      itemWrites.bump()
    })
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It changed while it was being closed. Try again.'
    ])
    store.close(racedItemUid, 'canceled', 'Cleanup', BOT_ACTOR, undefined)

    d.botConversationActsFor.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(MATE_CHAT, true)
    bots[0] = { ...bots[0]!, shares: [MATE_SHARE] }
    expect(await close([HOME, MATE_CHAT, TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is a Home Chat.',
      "It is a teammate's chat.",
      'closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
    seam.dispose('connectors_disabled')
  })
})
