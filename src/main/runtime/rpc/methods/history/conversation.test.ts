import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import '../../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { CONVERSATION_METHODS } from './conversation'
import {
  hostStub,
  dispatcher as structuredDispatcher
} from '../structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type * as ScannerService from '../../../../ai-vault/scan-service/session-scanner-service-spawn'
import type { readConversationTranscript } from '../../../../ai-vault/conversation-transcript-reader'
import { parseAgentSessionFile } from '../../../../ai-vault/parsing/session-scanner-agent-parser'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../../construction/runtime-desktop-surface'
import {
  ConversationReferenceSchema,
  ConversationReferencePageSchema
} from '#shared/conversation-reference'

vi.mock('../../../../ai-vault/scan-service/session-scanner-service-spawn', async (original) => ({
  ...(await original<typeof ScannerService>()),
  readConversationTranscriptInService: async (
    ...args: Parameters<typeof readConversationTranscript>
  ) =>
    (
      await import('../../../../ai-vault/conversation-transcript-reader')
    ).readConversationTranscript(...args)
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
    const forward = vi.fn(async () => ({
      reference: { uri: request.params.reference, title: 'Source', agent: 'codex' },
      messages: [],
      nextCursor: null,
      warnings: []
    }))
    const forwardCreate = vi.fn(async () => ({
      uri: request.params.reference,
      title: 'Source',
      agent: 'codex'
    }))
    try {
      setRuntimeDesktopSurface(null)
      expect(await dispatcher.dispatch(request)).toMatchObject({ ok: false })
      setRuntimeDesktopSurface({
        ...original,
        forwardConversationReference: forward,
        forwardConversationReferenceCreate: forwardCreate
      })
      expect(await dispatcher.dispatch(request)).toMatchObject({ ok: true })
      expect(forward).toHaveBeenCalledWith('conversation.read', request.params)
      const createParams = {
        source: { kind: 'transcript' as const, agent: 'codex' as const, sessionId: 'source' },
        executionHostId: 'runtime:source',
        title: 'Source'
      }
      expect(
        await dispatcher.dispatch({
          id: 'foreign-create',
          authToken: 'test',
          method: 'conversation.createReference',
          params: createParams
        })
      ).toMatchObject({ ok: true })
      expect(forwardCreate).toHaveBeenCalledWith(createParams)
      expect(
        await dispatcher.dispatch({
          ...request,
          params: { ...request.params, localOnly: true }
        })
      ).toMatchObject({ ok: false })
      expect(forward).toHaveBeenCalledTimes(1)
    } finally {
      setRuntimeDesktopSurface(original)
    }
  })

  it('applies paired and non-owner caller authorization to create forwarding before contacting the source', async () => {
    const original = getRuntimeDesktopSurface()
    const forwardCreate = vi.fn(async () => ({
      uri: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=runtime%3Asource',
      title: 'Source',
      agent: 'codex' as const
    }))
    const params = {
      source: { kind: 'transcript' as const, agent: 'codex' as const, sessionId: 'source' },
      executionHostId: 'runtime:source',
      title: 'Source'
    }
    try {
      setRuntimeDesktopSurface({
        ...original,
        forwardConversationReferenceCreate: forwardCreate
      })
      const paired = structuredDispatcher({}, CONVERSATION_METHODS, {
        kind: 'runtime-paired',
        grants: []
      })
      const controller = new AbortController()
      expect(
        await paired.dispatch(
          {
            id: 'paired-create',
            authToken: 'test',
            method: 'conversation.createReference',
            params
          },
          { signal: controller.signal }
        )
      ).toMatchObject({ ok: true })
      expect(forwardCreate).toHaveBeenCalledWith(params, {
        ownWslHostsOnly: true,
        signal: controller.signal
      })
      expect(
        await paired.dispatch(
          {
            id: 'child-paired-create',
            authToken: 'test',
            method: 'conversation.createReference',
            params
          },
          { pairedDeviceParentId: 'parent-device' }
        )
      ).toMatchObject({ ok: false })
      const mobile = structuredDispatcher({}, CONVERSATION_METHODS, { kind: 'mobile' })
      expect(
        await mobile.dispatch({
          id: 'mobile-create',
          authToken: 'test',
          method: 'conversation.createReference',
          params
        })
      ).toMatchObject({ ok: false })
      const teammate = structuredDispatcher({}, CONVERSATION_METHODS, {
        kind: 'bot-share',
        botId: 'bot-1',
        accountId: 'acct-1'
      })
      expect(
        await teammate.dispatch({
          id: 'teammate-create',
          authToken: 'test',
          method: 'conversation.createReference',
          params
        })
      ).toMatchObject({ ok: false })
      expect(forwardCreate).toHaveBeenCalledTimes(1)
    } finally {
      setRuntimeDesktopSurface(original)
    }
  })

  it('refuses creating a reference for a removed bot group member session', async () => {
    const dispatcher = structuredDispatcher({}, CONVERSATION_METHODS)
    expect(
      await dispatcher.dispatch({
        id: 'removed-bot-group-member',
        authToken: 'test',
        method: 'conversation.createReference',
        params: {
          source: {
            kind: 'structured',
            sessionId: 'bot-group-member-removed',
            workspaceId: 'workspace'
          },
          title: 'Removed member'
        }
      })
    ).toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })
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
    const cursor = { epoch: 'native-epoch', sequence: 2 }
    vi.spyOn(host, 'history').mockResolvedValue({
      ok: true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reference reads only the page's items, epoch, window and paging flags.
      page: {
        sessionId: record.sessionId,
        epoch: cursor.epoch,
        direction: 'tail',
        items,
        removedItemIds: [],
        submissions: [],
        window: { oldest: null, newest: cursor, nextCursor: cursor },
        hasOlder: false,
        hasNewer: false,
        working: false
      } as AgentSessionHistoryPage
    })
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

  it('registers a source, persists its identity, and serves paginated reads and session-only search', async () => {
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
        file: { path: filePath, mtimeMs: 1, modifiedAt: '1970-01-01T00:00:00.001Z' }
      },
      process.platform
    )
    expect(session).not.toBeNull()
    const dispatcher = structuredDispatcher(
      {
        listAiVaultSessions: async () => ({
          sessions: [session],
          issues: [],
          scannedAt: '2026-12-29T00:00:00.000Z'
        }),
        parts: {
          host: { getRuntimeId: () => 'fixture-runtime' },
          chatHost: { ensureStructuredAgentSessionHost: async () => {} }
        }
      },
      CONVERSATION_METHODS
    )
    const registered = await dispatcher.dispatch({
      id: 'register',
      authToken: 'test',
      method: 'conversation.createReference',
      params: {
        source: { kind: 'transcript', agent: 'cursor', sessionId: 'cursor-session', filePath },
        title: 'Cursor work'
      }
    })
    if (!registered.ok) {
      throw new Error(registered.error.message)
    }
    const reference = ConversationReferenceSchema.parse(registered.result)
    expect(reference.uri).not.toContain(root)
    const read = async (params: object) => {
      const result = await dispatcher.dispatch({
        id: 'read',
        authToken: 'test',
        method: 'conversation.read',
        params: { reference: reference.uri, ...params }
      })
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
  })
})
