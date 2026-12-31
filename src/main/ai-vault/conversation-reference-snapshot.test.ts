import { readWithConversationActivity } from './conversation-reference-activity'
import { randomUUID } from 'node:crypto'
import type { ConversationReferenceCut } from './conversation-reference-store'
import {
  ConversationReferenceCreateParams,
  conversationReferenceRangeStart,
  conversationReferenceSnapshotCount,
  conversationReferenceUri,
  conversationReferenceToken,
  type ConversationSelection,
  type ConversationReferenceRead
} from '#shared/conversation-reference'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '#shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createLocalConversationReference,
  readLocalConversationReference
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
let target: AgentJournalSnapshot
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
  target = at('target', [])
  snapshot = at('e1', [said('a1', 'user', 'plan the map', 1), said('a2', 'assistant', 'lanes', 2)])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: references read only `deps.store.getRecord` and `history`; the rest of the host is never reached.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (sessionId: string) =>
          sessionId === 'claude_source' || sessionId === 'claude_target'
            ? { sessionId, provider: 'claude', location: { workspaceId: 'repo::/main' } }
            : null
      }
    },
    // One history page carries the whole journal, as a short chat's does.
    history: vi.fn(async ({ sessionId }: { sessionId: string }) => {
      const journal = sessionId === 'claude_target' ? target : snapshot
      return {
        ok: true,
        page: {
          epoch: journal.cursor.epoch,
          items: journal.items,
          submissions: [],
          window: { oldest: null, newest: journal.cursor, nextCursor: journal.cursor },
          liveCursor: journal.cursor,
          hasOlder: false,
          working
        }
      }
    })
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

function oldReference(cut?: ConversationReferenceCut) {
  const id = randomUUID()
  const dir = join(userData, 'conversation-references')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({
      source: { kind: 'structured', sessionId: 'claude_source', workspaceId: 'repo::/main' },
      title: 'Old',
      agent: 'claude'
    })
  )
  if (cut) {
    writeFileSync(join(dir, `${id}.cut.json`), JSON.stringify(cut))
  }
  return conversationReferenceUri(id, 'local', cut?.messageCount, cut?.fromMessage)
}

// Before the picker was removed, the saved guard could narrow an otherwise identical prefix.
async function oldGuard(selection: ConversationSelection, follow: 'live' | 'snapshot') {
  const made = await create()
  const id = new URL(made.uri).pathname.slice(1)
  const path = join(userData, 'conversation-references', `${id}.json`)
  const stored = JSON.parse(readFileSync(path, 'utf8'))
  const first =
    selection.kind === 'excerpt'
      ? selection.message
      : selection.kind === 'messages'
        ? selection.first
        : 0
  const uri = conversationReferenceUri(
    id,
    'local',
    follow === 'snapshot' ? stored.guard.through : undefined,
    first
  )
  writeFileSync(
    path,
    JSON.stringify({ ...stored, uri, guard: { ...stored.guard, selection, follow } })
  )
  return uri
}

describe('whole live conversation references', () => {
  it('includes later messages while old fixed links stop at the original turn', async () => {
    const reference = await create()
    const pinned = await oldGuard({ kind: 'all' }, 'snapshot')
    expect(conversationReferenceSnapshotCount(reference.uri)).toBeNull()
    expect(conversationReferenceSnapshotCount(pinned)).toBe(2)
    const before = await readLocalConversationReference({ reference: reference.uri, limit: 1 })
    expect(before).toMatchObject({ follow: 'live', selection: { kind: 'all' } })
    snapshot = at('e1', [...snapshot.items, said('a3', 'user', 'add forks', 3)])
    expect(await texts(reference.uri)).toEqual({
      texts: ['plan the map', 'lanes', 'add forks'],
      warnings: []
    })
    expect(await texts(pinned)).toEqual({ texts: ['plan the map', 'lanes'], warnings: [] })
    await expect(
      readLocalConversationReference({ reference: reference.uri, cursor: before!.nextCursor! })
    ).rejects.toThrow('changed')
    await expect(
      readLocalConversationReference({
        reference: reference.uri,
        cursor: before!.nextCursor!,
        version: before!.version,
        limit: 1,
        fromMessage: 1,
        textOffset: 0,
        versionThrough: 2
      })
    ).rejects.toThrow('changed')
  })

  it('follows an unfinished turn without pinning partial output or changing an earlier cut', async () => {
    const pinned = oldReference({
      journalItemId: 'a2',
      journalSequence: 2,
      journalEpoch: 'e1',
      messageCount: 2
    })
    snapshot = at('e1', [
      ...snapshot.items,
      said('a3', 'user', 'add forks', 3),
      said('a4', 'assistant', 'blue', 4)
    ])
    working = true
    const reference = await create()
    expect(conversationReferenceSnapshotCount(reference.uri)).toBeNull()
    expect((await texts(reference.uri)).texts).toEqual([
      'plan the map',
      'lanes',
      'add forks',
      'blue'
    ])
    snapshot = at('e1', [...snapshot.items.slice(0, 3), said('a4', 'assistant', 'blue wires', 4)])
    working = false
    expect((await texts(reference.uri)).texts).toEqual([
      'plan the map',
      'lanes',
      'add forks',
      'blue wires'
    ])
    expect((await texts(pinned)).texts).toEqual(['plan the map', 'lanes'])
  })

  it('refuses a replacement conversation after a rewind', async () => {
    const reference = await create()
    const pinned = await oldGuard({ kind: 'all' }, 'snapshot')
    snapshot = at('e2', [said('b1', 'user', 'start over', 1)])
    await expect(texts(reference.uri)).rejects.toThrow('changed')
    await expect(texts(pinned)).rejects.toThrow('changed')
  })
})

describe('old range references', () => {
  it('preserves both ends of legacy cuts and guarded ranges across appends and search', async () => {
    snapshot = at('e1', [
      ...snapshot.items,
      said('a3', 'user', 'add forks', 3),
      said('a4', 'assistant', 'blue wires', 4)
    ])
    const old = oldReference({
      journalItemId: 'a4',
      journalSequence: 4,
      journalEpoch: 'e1',
      messageCount: 4,
      fromMessage: 2
    })
    const pinned = await oldGuard({ kind: 'messages', first: 2, last: 3 }, 'snapshot')
    snapshot = at('e1', [
      ...snapshot.items,
      said('a5', 'user', 'add merges', 5),
      said('a6', 'assistant', 'two sources', 6)
    ])
    for (const reference of [old, pinned]) {
      expect(conversationReferenceRangeStart(reference)).toBe(2)
      expect(conversationReferenceSnapshotCount(reference)).toBe(4)
      expect((await texts(reference)).texts).toEqual(['add forks', 'blue wires'])
      expect(
        (
          await readLocalConversationReference({ reference, fromMessage: 0, query: 'add' })
        )?.messages.map((m) => m.text)
      ).toEqual(['add forks'])
    }
    await expect(texts(pinned.replace('&from=2', ''))).rejects.toThrow('no longer matches')
    await expect(texts(old.replace('&from=2', '&from=3'))).rejects.toThrow('no longer matches')
    await expect(texts(old.replace('&at=4', '&at=3'))).rejects.toThrow('no longer matches')
    snapshot = at('e2', snapshot.items)
    await expect(texts(old)).rejects.toThrow('rewound')
  })

  it('rejects stale creation options instead of widening an old client request', () => {
    const input = {
      source: { kind: 'structured', sessionId: 'claude_source', workspaceId: 'repo::/main' },
      title: 'Plan'
    }
    for (const range of [
      { fromItemId: 'a3', toItemId: 'a5', epoch: 'e1' },
      { fromItemId: 'a5', toItemId: 'a1', epoch: 'e1' },
      { fromItemId: 'a1', toItemId: 'a3', epoch: 'e0' }
    ]) {
      expect(ConversationReferenceCreateParams.safeParse({ ...input, range }).success).toBe(false)
    }
    expect(
      ConversationReferenceCreateParams.safeParse({ ...input, follow: 'snapshot' }).success
    ).toBe(false)
  })
})

describe('source boundaries', () => {
  it('clips before search and never lets a link edit widen a selection', async () => {
    snapshot = at('e1', [
      said('1', 'user', 'private', 1),
      said('2', 'assistant', 'same secret same', 2),
      said('3', 'user', 'next', 3)
    ])
    const reference = await oldGuard({ kind: 'excerpt', message: 1, start: 12, end: 16 }, 'live')
    const page = await readLocalConversationReference({ reference })
    expect(page?.messages).toMatchObject([{ messageIndex: 1, textOffset: 12, text: 'same' }])
    expect(
      (await readLocalConversationReference({ reference, query: 'secret' }))?.messages
    ).toEqual([])
    await expect(texts(reference.replace('&from=1', ''))).rejects.toThrow('no longer matches')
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
    const reference = await oldGuard({ kind: 'recent', turns: 1 }, 'live')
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
    const reference = oldReference()
    await expect(texts(`${reference}&at=2`)).rejects.toThrow('no longer matches')
    await expect(texts(`${reference}&from=1`)).rejects.toThrow('no longer matches')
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
    const sessionId = 'claude_target'
    target = at('target', [said('3', 'user', conversationReferenceToken(ref), 3)])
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
    target = at('target', [...target.items, said('4', 'assistant', link, 4)])
    snapshot = at('e1', [...snapshot.items, said('a3', 'user', 'append', 3)])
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
    snapshot = at('e1', [said('a1', 'user', 'replaced', 1), ...snapshot.items.slice(1)])
    await expect(readWithConversationActivity(jump, read, check)).rejects.toThrow('changed')
  })
})
