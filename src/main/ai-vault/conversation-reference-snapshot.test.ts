import { readWithConversationActivity } from './conversation-reference-activity'
import { saveConversationReference } from './conversation-reference-store'
import {
  conversationReferenceToken,
  type ConversationReferenceRead
} from '#shared/conversation-reference'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  conversationReferenceRangeStart,
  conversationReferenceSnapshotCount
} from '../../shared/conversation-reference'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createLocalConversationReference,
  readLocalConversationReference,
  retargetLocalConversationReference
} from './conversation-reference-reader'

const said = (
  itemId: string,
  role: 'user' | 'assistant',
  text: string,
  sequence: number
): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: sequence,
  body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
})

let userData = ''
let snapshot: AgentJournalSnapshot
let working = false

const at = (epoch: string, items: AgentJournalRenderItem[]): AgentJournalSnapshot => ({
  sessionId: 'claude_source',
  cursor: { epoch, sequence: items.at(-1)?.sequence ?? 0 },
  items,
  submissions: []
})

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-reference-'))
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  working = false
  snapshot = at('e1', [said('a1', 'user', 'plan the map', 1), said('a2', 'assistant', 'lanes', 2)])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: references read only `deps.store.getRecord` and `history`; the rest of the host is never reached.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (sessionId: string) =>
          sessionId === 'claude_source'
            ? { sessionId, provider: 'claude', location: { workspaceId: 'repo::/main' } }
            : null
      }
    },
    // One history page carries the whole journal, as a short chat's does.
    history: vi.fn(async () => ({
      ok: true,
      page: {
        epoch: snapshot.cursor.epoch,
        items: snapshot.items,
        submissions: [],
        window: { oldest: null, newest: snapshot.cursor, nextCursor: snapshot.cursor },
        liveCursor: snapshot.cursor,
        hasOlder: false,
        working
      }
    }))
  } as never)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  rmSync(userData, { recursive: true, force: true })
})

const create = () =>
  createLocalConversationReference(
    {
      source: { kind: 'structured', sessionId: 'claude_source', workspaceId: 'repo::/main' },
      title: 'Plan'
    },
    async () => ({ sessions: [], issues: [], scannedAt: '' })
  )

const texts = async (uri: string) => {
  const page = await readLocalConversationReference({ reference: uri })
  return { texts: page?.messages.map((message) => message.text), warnings: page?.warnings }
}

describe('snapshot conversation references', () => {
  it('keeps reading what the source said when the reference was made', async () => {
    const reference = await create()
    expect(conversationReferenceSnapshotCount(reference.uri)).toBe(2)
    snapshot = at('e1', [...snapshot.items, said('a3', 'user', 'add forks', 3)])
    expect(await texts(reference.uri)).toEqual({ texts: ['plan the map', 'lanes'], warnings: [] })
  })

  it('leaves out the turn still running when the reference is made', async () => {
    snapshot = at('e1', [...snapshot.items, said('a3', 'user', 'add forks', 3)])
    working = true
    const reference = await create()
    expect(conversationReferenceSnapshotCount(reference.uri)).toBe(2)
    snapshot = at('e1', [...snapshot.items, said('a4', 'assistant', 'blue wires', 4)])
    expect((await texts(reference.uri)).texts).toEqual(['plan the map', 'lanes'])
  })

  it('makes a live reference beside a snapshot, and pins a live one where the source is now', async () => {
    const snapshot0 = await create()
    snapshot = at('e1', [...snapshot.items, said('a3', 'user', 'add forks', 3)])
    const live = await retargetLocalConversationReference({
      reference: snapshot0.uri,
      follow: 'live'
    })
    expect(conversationReferenceSnapshotCount(live!.uri)).toBeNull()
    expect((await texts(live!.uri)).texts).toHaveLength(3)
    // The snapshot the message was made with still reads what it did.
    expect((await texts(snapshot0.uri)).texts).toHaveLength(2)
    const pinned = await retargetLocalConversationReference({
      reference: live!.uri,
      follow: 'snapshot'
    })
    expect(conversationReferenceSnapshotCount(pinned!.uri)).toBe(3)
  })

  it('refuses a replacement conversation after a rewind past the snapshot', async () => {
    const reference = await create()
    snapshot = at('e2', [said('b1', 'user', 'start over', 1)])
    await expect(texts(reference.uri)).rejects.toThrow('changed')
  })
})

describe('range conversation references', () => {
  const turns = () =>
    at('e1', [
      said('a1', 'user', 'plan the map', 1),
      said('a2', 'assistant', 'lanes', 2),
      said('a3', 'user', 'add forks', 3),
      said('a4', 'assistant', 'blue wires', 4),
      said('a5', 'user', 'add merges', 5),
      said('a6', 'assistant', 'two sources', 6)
    ])
  const ranged = (fromItemId: string, toItemId: string, epoch = 'e1') =>
    createLocalConversationReference(
      {
        source: { kind: 'structured', sessionId: 'claude_source', workspaceId: 'repo::/main' },
        title: 'Plan',
        range: { fromItemId, toItemId, epoch }
      },
      async () => ({ sessions: [], issues: [], scannedAt: '' })
    )

  it('reads only the turns it was cut to, and retains both ends when repinned', async () => {
    snapshot = turns()
    const reference = await ranged('a3', 'a3')
    expect(conversationReferenceRangeStart(reference.uri)).toBe(2)
    expect(conversationReferenceSnapshotCount(reference.uri)).toBe(4)
    expect((await texts(reference.uri)).texts).toEqual(['add forks', 'blue wires'])
    const followed = await retargetLocalConversationReference({
      reference: reference.uri,
      follow: 'snapshot'
    })
    expect(conversationReferenceRangeStart(followed!.uri)).toBe(2)
    expect((await texts(followed!.uri)).texts).toEqual(['add forks', 'blue wires'])
  })

  it('refuses a range that ends in a running turn, runs backwards, or was read before a rewind', async () => {
    snapshot = turns()
    working = true
    await expect(ranged('a3', 'a5')).rejects.toThrow('still running')
    expect((await texts((await ranged('a1', 'a3')).uri)).texts).toHaveLength(4)
    working = false
    await expect(ranged('a5', 'a1')).rejects.toThrow('ends before it starts')
    await expect(ranged('a1', 'a3', 'e0')).rejects.toThrow('changed since')
  })
})

describe('source boundaries', () => {
  it('clips before search and never lets cursors or a follow change widen a selection', async () => {
    snapshot = at('e1', [
      said('1', 'user', 'private', 1),
      said('2', 'assistant', 'same secret same', 2),
      said('3', 'user', 'next', 3)
    ])
    const { uri } = await create()
    const version = (await readLocalConversationReference({ reference: uri }))!.version
    const narrow = await retargetLocalConversationReference({
      reference: uri,
      version,
      follow: 'live',
      selection: { kind: 'excerpt', message: 1, start: 12, end: 16 }
    })
    const reference = narrow!.uri
    const page = await readLocalConversationReference({ reference })
    expect(page?.messages).toMatchObject([{ messageIndex: 1, textOffset: 12, text: 'same' }])
    expect(
      (await readLocalConversationReference({ reference, query: 'secret' }))?.messages
    ).toEqual([])
    await expect(
      retargetLocalConversationReference({
        reference,
        version: page!.version,
        follow: 'snapshot',
        selection: { kind: 'all' }
      })
    ).rejects.toThrow('changed')
    snapshot = at('e1', [
      said('1', 'user', 'private', 1),
      said('2', 'assistant', 'same secret else', 2),
      said('3', 'user', 'next', 3)
    ])
    await expect(texts(reference)).rejects.toThrow('changed')
  })
  it('binds a recent window to its version and rejects even a correctly shaped earlier cursor', async () => {
    snapshot = at('e1', [
      ...snapshot.items,
      said('3', 'user', 'new', 3),
      said('4', 'assistant', 'answer', 4)
    ])
    const { uri } = await create()
    const version = (await readLocalConversationReference({ reference: uri }))!.version
    const { uri: reference } = (await retargetLocalConversationReference({
      reference: uri,
      version,
      follow: 'live',
      selection: { kind: 'recent', turns: 1 }
    }))!
    const page = await readLocalConversationReference({ reference, limit: 1 })
    const forged = JSON.parse(Buffer.from(page!.nextCursor!, 'base64url').toString())
    forged.message = 0
    expect(
      (
        await readLocalConversationReference({
          reference,
          cursor: Buffer.from(JSON.stringify(forged)).toString('base64url')
        })
      )?.messages.map((m) => m.text)
    ).toEqual(['new', 'answer'])
    snapshot = at('e1', [...snapshot.items, said('5', 'user', 'last', 5)])
    expect((await texts(reference)).texts).toEqual(['last'])
    await expect(
      readLocalConversationReference({ reference, cursor: page!.nextCursor! })
    ).rejects.toThrow('changed')
    await expect(
      readLocalConversationReference({ reference, version: page!.version })
    ).rejects.toThrow('changed')
  })
  it('reads old live links, then rejects a permission loss during a read', async () => {
    const { uri: reference } = await saveConversationReference(
      {
        source: { kind: 'structured', sessionId: 'claude_source', workspaceId: 'repo::/main' },
        title: 'Old'
      },
      'claude'
    )
    expect((await texts(reference)).texts).toEqual(['plan the map', 'lanes'])
    let allowed = true
    await expect(
      readLocalConversationReference(
        { reference },
        undefined,
        async () => {
          allowed = false
        },
        () => {
          if (!allowed) {
            throw new Error('permission revoked')
          }
        }
      )
    ).rejects.toThrow('permission revoked')
  })
  it('counts only distinct returned messages for this user turn, and verifies citation and retry provenance', async () => {
    const ref = await create()
    const reference = ref.uri
    const sessionId = 'claude_source'
    snapshot = at('e1', [...snapshot.items, said('3', 'user', conversationReferenceToken(ref), 3)])
    const read = async (req: ConversationReferenceRead) =>
      (await readLocalConversationReference(req))!
    const check = () => {}
    const activity = { sessionId, messageId: '3' }
    const status = async () =>
      (await readWithConversationActivity({ reference, activity }, read, check)).activity
    await readWithConversationActivity({ reference }, read, check)
    expect(await status()).toEqual({ state: 'added', count: 0 })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const pending = readWithConversationActivity(
      { reference, limit: 1 },
      async (req) => {
        started.resolve()
        await finish.promise
        return read(req)
      },
      check,
      sessionId
    )
    await started.promise
    expect(await status()).toEqual({ state: 'reading', count: 0 })
    const other = await readWithConversationActivity(
      { reference, activity: { sessionId, messageId: 'a1' } },
      read,
      check
    )
    expect(other.activity).toEqual({ state: 'added', count: 0 })
    finish.resolve()
    const first = await pending
    await readWithConversationActivity({ reference, query: 'plan' }, read, check, sessionId)
    expect(await status()).toEqual({ state: 'read', count: 1 })
    await readWithConversationActivity(
      { reference, cursor: first.nextCursor! },
      read,
      check,
      sessionId
    )
    expect(await status()).toEqual({ state: 'read', count: 2 })
    await expect(
      readWithConversationActivity(
        { reference },
        async () => {
          throw new Error('offline')
        },
        check,
        sessionId
      )
    ).rejects.toThrow('offline')
    expect(await status()).toEqual({ state: 'failed', count: 2 })
    await readWithConversationActivity(
      { reference, activity: { ...activity, retry: true } },
      read,
      check
    )
    expect(await status()).toEqual({ state: 'read', count: 2 })
    const link = first.messages[0]!.citation!
    const citation = link.split('&cite=')[1]!.slice(0, -1)
    snapshot = at('e1', [...snapshot.items, said('4', 'assistant', link, 4)])
    const jump = { reference, activity: { sessionId, messageId: '4', citation } }
    expect(
      (await readWithConversationActivity(jump, read, check)).messages.map((m) => m.text)
    ).toEqual(['plan the map'])
    await expect(
      readWithConversationActivity(
        { ...jump, activity: { ...jump.activity, messageId: '3' } },
        read,
        check
      )
    ).rejects.toThrow('does not match')
  })
})
