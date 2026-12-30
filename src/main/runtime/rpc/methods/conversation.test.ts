import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import SyncDatabase from '../../../sqlite/sync-database'
import {
  historySession,
  installChats
} from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { BotGroupStore } from '../../../bots/groups/bot-group-store'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import { BotGroupDb } from '../../orchestration/db/bot-groups/bot-group-store-db'
import { CONVERSATION_METHODS } from './conversation'
import {
  hostStub,
  dispatcher as structuredDispatcher
} from './structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type * as ScannerService from '../../../ai-vault/scan-service/session-scanner-service-spawn'
import type { readConversationTranscript } from '../../../ai-vault/conversation-transcript-reader'
import { parseAgentSessionFile } from '../../../ai-vault/parsing/session-scanner-agent-parser'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../construction/runtime-desktop-surface'
import {
  ConversationReferenceSchema,
  ConversationReferencePageSchema
} from '#shared/conversation-reference'

vi.mock('../../../ai-vault/scan-service/session-scanner-service-spawn', async (original) => ({
  ...(await original<typeof ScannerService>()),
  readConversationTranscriptInService: async (
    ...args: Parameters<typeof readConversationTranscript>
  ) =>
    (await import('../../../ai-vault/conversation-transcript-reader')).readConversationTranscript(
      ...args
    )
}))

const roots: string[] = []
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('conversation reference RPC', () => {
  it('forwards missing source references only through the installed desktop connection owner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-reference-routing-'))
    roots.push(root)
    installFakeAppEnvironment({ getPath: () => root })
    const original = getRuntimeDesktopSurface()
    const dispatcher = structuredDispatcher({}, CONVERSATION_METHODS)
    const request = {
      id: 'foreign-read',
      authToken: 'test',
      method: 'conversation.read',
      params: {
        reference:
          'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=runtime%3Asource'
      }
    }
    const forward = vi.fn(async () => ({ messages: [], nextCursor: null, warnings: [] }))
    try {
      setRuntimeDesktopSurface(null)
      expect(await dispatcher.dispatch(request)).toMatchObject({ ok: false })
      setRuntimeDesktopSurface({ ...original, forwardConversationReference: forward })
      expect(await dispatcher.dispatch(request)).toMatchObject({ ok: true })
      expect(forward).toHaveBeenCalledWith('conversation.read', request.params)
      expect(
        await dispatcher.dispatch({
          ...request,
          params: { ...request.params, localOnly: true }
        })
      ).toMatchObject({ ok: false })
      expect(forward).toHaveBeenCalledTimes(1)

      // Direct runtime-paired clients are restricted to this desktop's own WSL hosts.
      expect(
        await dispatcher.dispatch(request, {
          callerScope: { kind: 'runtime-paired', grants: [], browser: true }
        })
      ).toMatchObject({ ok: true })
      expect(forward).toHaveBeenLastCalledWith('conversation.read', request.params, {
        ownWslHostsOnly: true
      })

      // Delegated paired clients and mobile clients cannot pivot via desktop's pairing credentials.
      expect(
        await dispatcher.dispatch(request, {
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceParentId: 'parent-desktop'
        })
      ).toMatchObject({ ok: false })
      expect(
        await dispatcher.dispatch(request, {
          callerScope: { kind: 'mobile' }
        })
      ).toMatchObject({ ok: false })
      expect(forward).toHaveBeenCalledTimes(2)
    } finally {
      setRuntimeDesktopSurface(original)
    }
  })

  it('omits rejected and queued sends from native conversation reads while keeping delivered messages', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-native-submissions-'))
    roots.push(root)
    installFakeAppEnvironment({ getPath: () => root })
    const host = hostStub()
    const record = agentSessionRecordFixture()
    const deliveredId = 'client-delivered'
    const rejectedId = 'client-rejected'
    const queuedId = 'client-queued'
    const items: AgentJournalRenderItem[] = [
      {
        itemId: agentJournalSubmissionKey(deliveredId),
        sequence: 1,
        revision: 1,
        observedAt: 1000,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'delivered ask' }] }
      },
      {
        itemId: 'assistant-1',
        sequence: 2,
        revision: 1,
        observedAt: 1001,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'delivered reply' }]
        }
      },
      {
        itemId: agentJournalSubmissionKey(rejectedId),
        sequence: 3,
        revision: 1,
        observedAt: 1002,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'rejected send' }] }
      },
      {
        itemId: agentJournalSubmissionKey(queuedId),
        sequence: 4,
        revision: 1,
        observedAt: 1003,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'queued send' }] }
      }
    ]
    const submissionsByItemId = new Map<string, AgentJournalSubmission>([
      [
        agentJournalSubmissionKey(deliveredId),
        {
          clientMessageId: deliveredId,
          fence: 1,
          payloadFingerprint: 'fp-delivered',
          dispatchState: 'accepted',
          providerItemId: null,
          reason: null,
          submittedAt: 1000,
          resolvedAt: 1000,
          acceptedSequence: 1
        }
      ],
      [
        agentJournalSubmissionKey(rejectedId),
        {
          clientMessageId: rejectedId,
          fence: 1,
          payloadFingerprint: 'fp-rejected',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'failed',
          submittedAt: 1002,
          resolvedAt: 1002
        }
      ],
      [
        agentJournalSubmissionKey(queuedId),
        {
          clientMessageId: queuedId,
          fence: 1,
          payloadFingerprint: 'fp-queued',
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          submittedAt: 1003,
          resolvedAt: null,
          handoverRecorded: true
        }
      ]
    ])
    vi.spyOn(host.deps.store, 'getRecord').mockReturnValue(record)
    const reads = {
      cursor: async () => ({ epoch: 'native-epoch', sequence: 4 }),
      visitItems: async (
        _filter: unknown,
        visit: (
          id: string,
          seq: number,
          body: AgentJournalRenderItem['body'],
          attr: unknown,
          item: AgentJournalRenderItem
        ) => void
      ) => {
        for (const item of items) {
          visit(item.itemId, item.sequence, item.body, {}, item)
        }
      },
      input: async (op: { kind: string; reads?: readonly { kind: string; itemId?: string }[] }) => {
        if (op.kind === 'batch' && op.reads) {
          return {
            kind: 'batch',
            results: op.reads.map((entry) => ({
              kind: 'input-for-item',
              submission: entry.itemId ? submissionsByItemId.get(entry.itemId) : undefined
            }))
          }
        }
        return { kind: 'input-for-item', submission: undefined }
      }
    }
    Object.assign(host, { journalReads: async () => reads })
    setStructuredAgentSessionHost(host)
    const dispatcher = structuredDispatcher(
      { parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } } },
      CONVERSATION_METHODS
    )
    const created = await dispatcher.dispatch({
      id: 'create-native-sub',
      authToken: 'test',
      method: 'conversation.createReference',
      params: {
        source: {
          kind: 'structured',
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId
        },
        title: 'Native chat with ledger'
      }
    })
    if (!created.ok) {
      throw new Error(created.error.message)
    }
    const reference = ConversationReferenceSchema.parse(created.result)
    const read = await dispatcher.dispatch({
      id: 'read-native-sub',
      authToken: 'test',
      method: 'conversation.read',
      params: { reference: reference.uri }
    })
    if (!read.ok) {
      throw new Error(read.error.message)
    }
    expect(
      ConversationReferencePageSchema.parse(read.result).messages.map((message) => message.text)
    ).toEqual(['delivered ask', 'delivered reply'])
  })

  it('reads a native conversation through its journal without resuming its agent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-native-reference-'))
    roots.push(root)
    installFakeAppEnvironment({ getPath: () => root })
    const host = hostStub()
    const record = agentSessionRecordFixture()
    const items: AgentJournalRenderItem[] = ['native question', 'native answer'].map(
      (text, index) => ({
        itemId: `native-item-${index}`,
        sequence: index + 1,
        revision: 1,
        observedAt: 1000 + index,
        body: {
          kind: 'message',
          role: index === 0 ? 'user' : 'assistant',
          blocks: [{ type: 'text', text }]
        }
      })
    )
    vi.spyOn(host.deps.store, 'getRecord').mockReturnValue(record)
    const reads: Pick<Awaited<ReturnType<typeof host.journalReads>>, 'cursor' | 'visitItems'> = {
      cursor: async () => ({ epoch: 'native-epoch', sequence: 2 }),
      visitItems: async (_filter, visit) => {
        for (const item of items) {
          visit(item.itemId, item.sequence, item.body, {}, item)
        }
      }
    }
    Object.assign(host, { journalReads: async () => reads })
    setStructuredAgentSessionHost(host)
    const dispatcher = structuredDispatcher(
      { parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } } },
      CONVERSATION_METHODS
    )
    const created = await dispatcher.dispatch({
      id: 'create-native',
      authToken: 'test',
      method: 'conversation.createReference',
      params: {
        source: {
          kind: 'structured',
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId
        },
        title: 'Native Claude conversation'
      }
    })
    if (!created.ok) {
      throw new Error(created.error.message)
    }
    const reference = ConversationReferenceSchema.parse(created.result)
    const read = await dispatcher.dispatch({
      id: 'read-native',
      authToken: 'test',
      method: 'conversation.read',
      params: { reference: reference.uri }
    })
    if (!read.ok) {
      throw new Error(read.error.message)
    }
    expect(
      ConversationReferencePageSchema.parse(read.result).messages.map((message) => message.text)
    ).toEqual(['native question', 'native answer'])
    expect(host.reads.revealSession).not.toHaveBeenCalled()
  })

  it.each(['owner', 'mobile'] as const)(
    'serves host-listed transcripts and search to %s callers',
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), 'orca-conversation-rpc-'))
      roots.push(root)
      installFakeAppEnvironment({ getPath: () => root })
      const filePath = join(root, 'cursor-session.jsonl')
      await writeFile(
        filePath,
        `${[
          { role: 'user', content: 'opening request' },
          { role: 'assistant', content: 'answer with needle' }
        ]
          .map((line) => JSON.stringify(line))
          .join('\n')}\n`
      )
      const session = await parseAgentSessionFile(
        {
          agent: 'cursor',
          codexHome: null,
          file: { path: filePath, mtimeMs: 1, modifiedAt: new Date(1).toISOString() }
        },
        process.platform
      )
      expect(session).not.toBeNull()
      const listAiVaultSessions = vi.fn(async () => ({
        sessions: [session],
        issues: [],
        scannedAt: new Date(1).toISOString()
      }))
      const dispatcher = structuredDispatcher(
        {
          listAiVaultSessions,
          parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
        },
        CONVERSATION_METHODS
      )
      const scope = {
        callerScope: kind === 'mobile' ? { kind: 'mobile' as const } : { kind: 'owner' as const }
      }
      await expect(
        dispatcher.dispatch(
          {
            id: 'wrong-file',
            authToken: 'test',
            method: 'conversation.createReference',
            params: {
              source: {
                kind: 'transcript',
                agent: 'cursor',
                sessionId: 'cursor-session',
                filePath: join(root, 'other.jsonl')
              },
              title: 'Unlisted file'
            }
          },
          scope
        )
      ).resolves.toMatchObject({ ok: false })
      const registered = await dispatcher.dispatch(
        {
          id: 'register',
          authToken: 'test',
          method: 'conversation.createReference',
          params: {
            source: { kind: 'transcript', agent: 'cursor', sessionId: 'cursor-session', filePath },
            title: 'Cursor work'
          }
        },
        scope
      )
      expect(listAiVaultSessions).toHaveBeenCalledWith(
        { unlimited: true, includeAntigravityIdeSessions: true },
        undefined
      )
      expect(registered.ok).toBe(true)
      if (!registered.ok) {
        throw new Error(registered.error.message)
      }
      const reference = ConversationReferenceSchema.parse(registered.result)
      expect(reference.uri).not.toContain(root)
      const read = async (params: object) => {
        const result = await dispatcher.dispatch(
          {
            id: 'read',
            authToken: 'test',
            method: 'conversation.read',
            params: { reference: reference.uri, ...params }
          },
          scope
        )
        if (!result.ok) {
          throw new Error(result.error.message)
        }
        return ConversationReferencePageSchema.parse(result.result)
      }
      const first = await read({ limit: 1 })
      expect(first.messages.map((message) => message.text)).toEqual(['opening request'])
      const second = await read({ cursor: first.nextCursor, limit: 1 })
      expect(second.messages.map((message) => message.text)).toEqual(['answer with needle'])
      expect(second.nextCursor).toBeNull()
      expect((await read({ query: 'needle' })).messages.map((message) => message.text)).toEqual([
        'answer with needle'
      ])
    }
  )

  it('rechecks structured bot-group membership on reference creation and read', async () => {
    await loadBotSubsystems()
    const root = await mkdtemp(join(tmpdir(), 'orca-group-member-ref-'))
    roots.push(root)
    installFakeAppEnvironment({ getPath: () => root })
    const db = new SyncDatabase(':memory:')
    try {
      const activeSessionId = 'bot-group-member-active'
      const removedSessionId = 'bot-group-member-removed'
      const orchestration = { db, botGroups: new BotGroupDb(db) }
      const store = new BotGroupStore(db)
      const group = {
        id: 'group-1',
        name: 'Release',
        hostId: 'local' as const,
        revision: 1,
        folder: '/work/release',
        folderWorkspaceId: 'folder:release',
        createdAt: 0,
        members: [{ botId: 'bot-1', sessionId: activeSessionId }],
        formerSessionIds: [removedSessionId],
        replyMode: { kind: 'all' as const }
      }
      store.put(group)
      const activeRecord = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: activeSessionId })
      )
      const removedRecord = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: removedSessionId })
      )
      const host = hostStub()
      vi.spyOn(host.deps.store, 'getRecord').mockImplementation((sessionId) =>
        sessionId === activeSessionId
          ? activeRecord
          : sessionId === removedSessionId
            ? removedRecord
            : null
      )
      const items: AgentJournalRenderItem[] = [
        {
          itemId: 'group-item-1',
          sequence: 1,
          revision: 1,
          observedAt: 1000,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'group journal content' }]
          }
        }
      ]
      let revokeDuringRead: (() => void) | undefined
      const journalReads = vi.fn(async () => ({
        cursor: async () => ({ epoch: 'group-epoch', sequence: 1 }),
        visitItems: async (
          _filter: unknown,
          visit: (
            id: string,
            seq: number,
            body: AgentJournalRenderItem['body'],
            attr: unknown,
            item: AgentJournalRenderItem
          ) => void
        ) => {
          revokeDuringRead?.()
          for (const item of items) {
            visit(item.itemId, item.sequence, item.body, {}, item)
          }
        }
      }))
      Object.assign(host, { journalReads })
      setStructuredAgentSessionHost(host)
      const ensureHost = vi.fn(async () => {})
      const transcript = historySession({
        agent: 'claude',
        sessionId: 'provider-session-alpha-1',
        filePath: join(root, 'provider-session-alpha-1.jsonl')
      })
      const dispatcher = structuredDispatcher(
        {
          listAiVaultSessions: async () => ({
            sessions: [transcript],
            issues: [],
            scannedAt: new Date(1).toISOString()
          }),
          parts: {
            orchestration: { getOrchestrationDb: () => orchestration },
            chatHost: { ensureStructuredAgentSessionHost: ensureHost }
          }
        },
        CONVERSATION_METHODS
      )

      // A removed member cannot create a new reference.
      await expect(
        dispatcher.dispatch({
          id: 'create-removed',
          authToken: 'test',
          method: 'conversation.createReference',
          params: {
            source: {
              kind: 'structured',
              sessionId: removedSessionId,
              workspaceId: removedRecord.location.workspaceId
            },
            title: 'Removed bot chat'
          }
        })
      ).resolves.toMatchObject({
        ok: false,
        error: { message: 'This bot is no longer a member of the group.' }
      })
      expect(ensureHost).not.toHaveBeenCalled()

      // An active member can create and read its structured group journal reference.
      const created = await dispatcher.dispatch({
        id: 'create-active',
        authToken: 'test',
        method: 'conversation.createReference',
        params: {
          source: {
            kind: 'structured',
            sessionId: activeSessionId,
            workspaceId: activeRecord.location.workspaceId
          },
          title: 'Active bot chat'
        }
      })
      if (!created.ok) {
        throw new Error(created.error.message)
      }
      const reference = ConversationReferenceSchema.parse(created.result)
      const activeRead = await dispatcher.dispatch({
        id: 'read-active',
        authToken: 'test',
        method: 'conversation.read',
        params: { reference: reference.uri }
      })
      if (!activeRead.ok) {
        throw new Error(activeRead.error.message)
      }
      expect(
        ConversationReferencePageSchema.parse(activeRead.result).messages.map((m) => m.text)
      ).toEqual(['group journal content'])

      Object.assign(host.deps, { store: installChats([activeRecord]) })
      setStructuredAgentSessionHost(host)
      const createTranscript = () =>
        dispatcher.dispatch(
          {
            id: 'register-provider-transcript',
            authToken: 'test',
            method: 'conversation.createReference',
            params: {
              source: {
                kind: 'transcript',
                agent: transcript.agent,
                sessionId: transcript.sessionId,
                filePath: transcript.filePath
              },
              title: 'Listed member transcript'
            }
          },
          { callerScope: { kind: 'mobile' } }
        )
      const linked = await createTranscript()
      if (!linked.ok) {
        throw new Error(linked.error.message)
      }
      const saved = ConversationReferenceSchema.parse(linked.result)
      // Revocation during the journal scan must also discard the page that is in flight.
      revokeDuringRead = () => {
        store.put({
          ...group,
          revision: 2,
          members: [],
          formerSessionIds: [removedSessionId, activeSessionId]
        })
      }
      await expect(
        dispatcher.dispatch({
          id: 'read-during-removal',
          authToken: 'test',
          method: 'conversation.read',
          params: { reference: reference.uri }
        })
      ).resolves.toMatchObject({
        ok: false,
        error: { message: 'This bot is no longer a member of the group.' }
      })
      journalReads.mockClear()
      ensureHost.mockClear()
      await expect(createTranscript()).resolves.toMatchObject({
        ok: false,
        error: { message: 'This bot is no longer a member of the group.' }
      })
      await expect(
        dispatcher.dispatch(
          {
            id: 'read-removed-transcript',
            authToken: 'test',
            method: 'conversation.read',
            params: { reference: saved.uri }
          },
          { callerScope: { kind: 'mobile' } }
        )
      ).resolves.toMatchObject({
        ok: false,
        error: { message: 'This bot is no longer a member of the group.' }
      })
      await expect(
        dispatcher.dispatch({
          id: 'read-after-removal',
          authToken: 'test',
          method: 'conversation.read',
          params: { reference: reference.uri }
        })
      ).resolves.toMatchObject({
        ok: false,
        error: { message: 'This bot is no longer a member of the group.' }
      })
      expect(ensureHost).not.toHaveBeenCalled()
      expect(journalReads).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  })
})
