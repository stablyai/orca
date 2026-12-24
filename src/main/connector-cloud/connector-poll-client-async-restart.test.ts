import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/journal-sql-store'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  chatPaneKey,
  type ConversationChat
} from '../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPollClient } from './connector-poll-client'
import { ConnectorAccountTransport } from './connector-transport'
import { ConnectorTurnEvents } from './connector-turn-events'
import { FakeConnectorCloud } from './fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'
import { FakeWakeSockets } from './fake-wake-socket.test-fixture'
import type { ConnectorEvent } from '../../shared/connectors/connector-cloud-contract'

const FOLDER_ID = 'restart-order-folder-1'
const WORKSPACE_ID = folderWorkspaceKey(FOLDER_ID)
const RECENT_LINK_AT = 4_102_444_800_000

const askBody = (callId: string, title: string, options: string[]) => ({
  kind: 'message' as const,
  role: 'assistant' as const,
  blocks: [
    { type: 'text' as const, text: `${title}\n${options.map((o) => `- ${o}`).join('\n')}` },
    {
      type: 'tool-call' as const,
      name: CODEX_ASYNC_QUESTION_TOOL,
      callId,
      input: { questions: [{ title, options }] }
    }
  ]
})

const sentEvents = (fake: FakeConnectorCloud): ConnectorEvent[] =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeConnectorCloud.events stores ConnectorEvent records posted to /v1/connector/events.
  fake.events as ConnectorEvent[]

describe('ConnectorPollClient real restart start order for async questions', () => {
  it('warms open Slack questions before the first hello snapshot, keeps answered/skipped/approval closed, answers taps, and skips reconnect scans', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-slack-restart-'))
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-slack-outbox-'))
    const journalDb = await openTestAgentSessionDatabase(root)
    const db = new OrchestrationDb(':memory:')
    const openJournal = (sessionId: string) =>
      SqlAgentSessionJournal.open({
        database: journalDb,
        identity: {
          sessionId,
          workspaceId: WORKSPACE_ID,
          hostId: LOCAL_EXECUTION_HOST_ID,
          agent: 'codex',
          providerHandle: codexProviderHandle(`th-${sessionId}`)
        },
        now: () => 2_000
      })

    const link = (
      source: 'slack' | 'telegram',
      externalId: string,
      sessionId: string
    ): ExternalConversationLink => ({
      source,
      externalId,
      paneKey: chatPaneKey(sessionId),
      sessionId,
      agent: 'codex',
      place: 'Demo',
      createdAt: RECENT_LINK_AT,
      bot: { kind: 'bot', botId: 'bot-restart-1' }
    })

    // 1. Open async question (must survive restart in first snapshot)
    const jOpen = await openJournal('sess-open')
    await jOpen.appendItem(
      { provider: 'orca', clientMessageId: 'u-open' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Ask color' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const openAsk = await jOpen.appendItem(
      { provider: 'orca', clientMessageId: 'a-open' },
      askBody('call-open', 'Pick a color?', ['Red', 'Blue']),
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jOpen.close()

    // 2. Answered async question before restart (must stay closed)
    const jAns = await openJournal('sess-answered')
    await jAns.appendItem(
      { provider: 'orca', clientMessageId: 'a-ans' },
      askBody('call-ans', 'Pick a fruit?', ['Apple', 'Pear']),
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jAns.appendItem(
      { provider: 'orca', clientMessageId: 'u-ans' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Apple' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jAns.close()

    // 3. Skipped async question before restart (must stay closed)
    const jSkip = await openJournal('sess-skipped')
    const skipAsk = await jSkip.appendItem(
      { provider: 'orca', clientMessageId: 'a-skip' },
      askBody('call-skip', 'Pick a size?', ['Small', 'Large']),
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jSkip.close()

    // 4. Blocking approval that died with the restart (must stay closed as on main)
    const jApp = await openJournal('sess-approval')
    await jApp.appendItem(
      { provider: 'orca', clientMessageId: 'app-1' },
      {
        kind: 'approval',
        title: 'Bash',
        detail: null,
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jApp.close()

    // 5. Telegram link with open async question (must NOT be warmed or emitted on restart)
    const jTg = await openJournal('sess-tg')
    await jTg.appendItem(
      { provider: 'orca', clientMessageId: 'a-tg' },
      askBody('call-tg', 'TG color?', ['Cyan', 'Magenta']),
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await jTg.close()

    // 6. Many chats that never asked, all linked ahead of the open question.
    const quiet = Array.from({ length: 30 }, (_, index) => `sess-quiet-${index}`)
    for (const sessionId of quiet) {
      const journal = await openJournal(sessionId)
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `u-${sessionId}` },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hello' }] },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.close()
    }

    const links = [
      ...quiet.map((sessionId, index) => link('slack', `T1:C1:1600.${index}:U1`, sessionId)),
      link('slack', 'T1:C1:1700.2:U1', 'sess-answered'),
      link('slack', 'T1:C1:1700.3:U1', 'sess-skipped'),
      link('slack', 'T1:C1:1700.4:U1', 'sess-approval'),
      link('telegram', 'telegram:bot-1:chat-1:dm', 'sess-tg'),
      link('slack', 'T1:C1:1700.1:U1', 'sess-open')
    ]
    const folder = { id: FOLDER_ID, externalConversations: links }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
      updateFolderWorkspace: () => {}
    }

    const sent: { sessionId: string; text: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: at-rest chat stub matching post-restart desktop state (no loaded summary/work).
    const chat = {
      deps: {
        store: {
          getConversation: (sid: string) => ({
            currentFence: 1,
            provider: 'codex',
            ...(sid === 'sess-skipped' ? { asyncQuestionsSkippedThrough: skipAsk.itemId } : {})
          }),
          getRecord: () => ({ provider: 'codex' })
        },
        journalDatabase: journalDb
      },
      readStatusSummary: () => undefined,
      publishedWork: () => undefined,
      conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
      currentWork: async () => null,
      subscribeTurnCompletions: () => () => {},
      send: async (
        _scope: unknown,
        params: {
          envelope?: { sessionId?: string }
          body: { blocks: { type: string; text?: string }[] }
          beforeRun?: () => void
        }
      ) => {
        params.beforeRun?.()
        const sid = params.envelope?.sessionId ?? 'sess-open'
        const text = params.body.blocks.map((b) => b.text ?? '').join('')
        sent.push({ sessionId: sid, text })
        const j = await openJournal(sid)
        const row = await j.appendItem(
          { provider: 'orca', clientMessageId: `reply-${sent.length}` },
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await j.close()
        return {
          ok: true as const,
          replayed: false,
          fence: 1,
          cursor: row.cursor,
          value: {
            clientMessageId: `cm-${sent.length}`,
            submission: { clientMessageId: `cm-${sent.length}`, dispatchState: 'accepted' }
          }
        }
      }
    } as unknown as ConversationChat

    const host: ExternalConversationHost = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
      bots: {
        refusal: () => null,
        open: async () => ({ worktreeId: WORKSPACE_ID, sessionId: 'sess-open', agent: 'codex' }),
        workLinks: async () => []
      }
    }

    const paneListeners = new Set<(change: AgentPaneChange) => void>()
    const pointSpy = vi.spyOn(journalDb.readers, 'point')
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: (fn) => (paneListeners.add(fn), () => paneListeners.delete(fn)),
      promptsAudience: () => true
    })

    const fake = new FakeConnectorCloud()
    fake.features = ['prompts.audience']
    const wake = new FakeWakeSockets()
    const events = new ConnectorTurnEvents(userDataPath, 'ada')
    const client = new ConnectorPollClient({
      transport: new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch),
      events,
      seam,
      machine: { ...fakeMachine(() => fakeSeam()), conversationHost: () => host },
      random: () => 0.5,
      wakeSocketFactory: wake.factory
    })

    try {
      client.start()
      await vi.waitFor(() => {
        expect(sentEvents(fake).some((e) => e.kind === 'snapshot')).toBe(true)
      })

      // Only the Slack chats that ever asked were read: no Telegram, approval-only or quiet chat.
      expect(pointSpy).toHaveBeenCalledTimes(3)
      expect(pointSpy.mock.calls.map((c) => c[0].sessionId).sort()).toEqual([
        'sess-answered',
        'sess-open',
        'sess-skipped'
      ])

      const firstSnapshot = sentEvents(fake).find((e) => e.kind === 'snapshot')
      expect(firstSnapshot?.kind).toBe('snapshot')
      const byExt = new Map(
        (firstSnapshot?.kind === 'snapshot' ? firstSnapshot.conversations : []).map((c) => [
          c.conversation.externalId,
          c.prompt
        ])
      )

      // Open question survives restart in first snapshot with buttons + outlivesTurn.
      expect(byExt.get('T1:C1:1700.1:U1')).toMatchObject({
        kind: 'question',
        promptId: openAsk.itemId,
        question: 'Pick a color?',
        byReply: true,
        outlivesTurn: true,
        options: [
          { id: '1', label: 'Red' },
          { id: '2', label: 'Blue' }
        ]
      })
      // Answered, skipped, and dead approval stay closed; Telegram is never warmed.
      expect(byExt.get('T1:C1:1700.2:U1')).toBeNull()
      expect(byExt.get('T1:C1:1700.3:U1')).toBeNull()
      expect(byExt.get('T1:C1:1700.4:U1')).toBeNull()
      expect(byExt.has('telegram:bot-1:chat-1:dm')).toBe(false)

      // Late saved-status pane event after hello while still unopened must not close the warmed prompt.
      const prevEvents = sentEvents(fake).length
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
      paneListeners.forEach((fn) => fn({ paneKey: chatPaneKey('sess-open') } as AgentPaneChange))
      await Promise.resolve()
      expect(
        sentEvents(fake)
          .slice(prevEvents)
          .filter((e) => e.kind === 'prompt')
      ).toEqual([])

      // Reconnect (new hello) does NOT re-scan SQLite.
      const readsBeforeReconnect = pointSpy.mock.calls.length
      client.sayChanged()
      await Promise.resolve()
      expect(pointSpy).toHaveBeenCalledTimes(readsBeforeReconnect)

      // Tapping the surviving button answers the open question and closes it in SQLite.
      expect(
        await seam.answer(
          host,
          { source: 'slack', externalId: 'T1:C1:1700.1:U1' },
          openAsk.itemId,
          '1'
        )
      ).toEqual({ outcome: 'accepted' })
      expect(sent).toEqual([{ sessionId: 'sess-open', text: '> Pick a color?\n\nRed' }])
      expect(
        await seam.openAsyncQuestion(host, { source: 'slack', externalId: 'T1:C1:1700.1:U1' })
      ).toBeNull()
    } finally {
      client.stop()
      seam.dispose('connectors_disabled')
      await ConnectorTurnEvents.settled()
      await closeTestAgentSessionDatabase(root)
      rmSync(root, { recursive: true, force: true })
      rmSync(userDataPath, { recursive: true, force: true })
      db.close()
    }
  })

  it('does not start the chat host or query SQLite on startup when there are no Slack or Discord links', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-no-cloud-links-'))
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-no-cloud-outbox-'))
    const journalDb = await openTestAgentSessionDatabase(root)
    const db = new OrchestrationDb(':memory:')
    const tgLink: ExternalConversationLink = {
      source: 'telegram',
      externalId: 'telegram:bot-1:chat-2:dm',
      paneKey: chatPaneKey('sess-only-tg'),
      sessionId: 'sess-only-tg',
      agent: 'codex',
      place: 'DM',
      createdAt: RECENT_LINK_AT,
      bot: { kind: 'bot', botId: 'bot-1' }
    }
    const folder = { id: FOLDER_ID, externalConversations: [tgLink] }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
      updateFolderWorkspace: () => {}
    }
    const pointSpy = vi.spyOn(journalDb.readers, 'point')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal at-rest chat stub.
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) }, journalDatabase: journalDb },
      readStatusSummary: () => undefined,
      publishedWork: () => undefined
    } as unknown as ConversationChat
    const ensureSpy = vi.fn(async () => chat)
    const host: ExternalConversationHost = {
      chat: { current: () => null, ensure: ensureSpy, onChanged: () => () => {} },
      bots: {
        refusal: () => null,
        open: async () => ({ worktreeId: WORKSPACE_ID, sessionId: 'sess-only-tg', agent: 'codex' }),
        workLinks: async () => []
      }
    }
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      promptsAudience: () => true
    })
    const fake = new FakeConnectorCloud()
    fake.features = ['prompts.audience']
    const wake = new FakeWakeSockets()
    const client = new ConnectorPollClient({
      transport: new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch),
      events: new ConnectorTurnEvents(userDataPath, 'ada'),
      seam,
      machine: { ...fakeMachine(() => fakeSeam()), conversationHost: () => host },
      random: () => 0.5,
      wakeSocketFactory: wake.factory
    })
    try {
      client.start()
      await vi.waitFor(() => {
        expect(sentEvents(fake).some((e) => e.kind === 'snapshot')).toBe(true)
      })
      expect(ensureSpy).not.toHaveBeenCalled()
      expect(pointSpy).not.toHaveBeenCalled()
    } finally {
      client.stop()
      seam.dispose('connectors_disabled')
      await ConnectorTurnEvents.settled()
      await closeTestAgentSessionDatabase(root)
      rmSync(root, { recursive: true, force: true })
      rmSync(userDataPath, { recursive: true, force: true })
      db.close()
    }
  })

  it('bounds a hanging chat host ensure() to at most 2 seconds before connecting', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
      now: 1_800_000_000_000
    })
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hanging-ensure-outbox-'))
    const db = new OrchestrationDb(':memory:')
    const slackLink: ExternalConversationLink = {
      source: 'slack',
      externalId: 'T1:C1:1700.9:U1',
      paneKey: chatPaneKey('sess-hang'),
      sessionId: 'sess-hang',
      agent: 'codex',
      place: 'Demo',
      createdAt: RECENT_LINK_AT,
      bot: { kind: 'bot', botId: 'bot-hang-1' }
    }
    const folder = { id: FOLDER_ID, externalConversations: [slackLink] }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
      updateFolderWorkspace: () => {}
    }
    const ensureSpy = vi.fn(() => new Promise<ConversationChat>(() => {}))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host: ExternalConversationHost = {
      chat: { current: () => null, ensure: ensureSpy, onChanged: () => () => {} },
      bots: {
        refusal: () => null,
        open: async () => ({ worktreeId: WORKSPACE_ID, sessionId: 'sess-hang', agent: 'codex' }),
        workLinks: async () => []
      }
    }
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      promptsAudience: () => true
    })
    const fake = new FakeConnectorCloud()
    fake.features = ['prompts.audience']
    const wake = new FakeWakeSockets()
    const client = new ConnectorPollClient({
      transport: new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch),
      events: new ConnectorTurnEvents(userDataPath, 'ada'),
      seam,
      machine: { ...fakeMachine(() => fakeSeam()), conversationHost: () => host },
      random: () => 0.5,
      wakeSocketFactory: wake.factory
    })
    try {
      client.start()
      await vi.advanceTimersByTimeAsync(1_900)
      expect(ensureSpy).toHaveBeenCalledTimes(1)
      expect(sentEvents(fake).some((e) => e.kind === 'snapshot')).toBe(false)

      await vi.advanceTimersByTimeAsync(200)
      expect(sentEvents(fake).some((e) => e.kind === 'snapshot')).toBe(true)
      expect(client.hasActiveHello()).toBe(true)
      expect(warnSpy).toHaveBeenCalledWith(
        '[connectors] startup async question warm incomplete (0/1, errors=0)'
      )
    } finally {
      warnSpy.mockRestore()
      client.stop()
      seam.dispose('connectors_disabled')
      vi.useRealTimers()
      await ConnectorTurnEvents.settled()
      rmSync(userDataPath, { recursive: true, force: true })
      db.close()
    }
  })
})
