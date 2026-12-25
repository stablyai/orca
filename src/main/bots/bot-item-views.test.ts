import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { listOwnerItems, ownerViews } from '../runtime/rpc/methods/bots-items-owner-reads'
import type { RpcContext } from '../runtime/rpc/core'
import { botItemViewsFromRows, type BotItemViewDeps } from './bot-item-views'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const stores: BotItemsStore[] = []
const tempDirs: string[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function record(description: string | null): BotItemRecord {
  return {
    uid: 'item-1',
    number: 1,
    ownerBotId: 'bot-1',
    assigneeKind: null,
    chatId: 'chat-1',
    source: { kind: 'home', title: null },
    madeBy: null,
    title: 'Sample item',
    description,
    doneMeans: 'Merged',
    status: 'working',
    questionEvent: null,
    waitEvent: null,
    reassignEvent: null,
    closeNote: null,
    version: 1,
    lastEventId: 1,
    snoozedUntil: null,
    lastActivityAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
    closedAt: null,
    actsForAccounts: null
  }
}

describe('botItemViewsFromRows', () => {
  const deps: BotItemViewDeps = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readLinkedWorkers and linkView are unused when links are empty.
    join: {
      readLinkedWorkers: async () => new Map(),
      linkView: () => {
        throw new Error('no links')
      }
    } as unknown as BotItemViewDeps['join'],
    bots: () => [],
    owningChat: () => ({ id: 'chat-1', kind: 'home', title: null })
  }
  const emptyRows = (item: BotItemRecord) => ({
    items: [item],
    links: {},
    questions: {},
    waits: {},
    othersLast: {},
    waitingAsks: {}
  })

  it('caps plain-text descriptionSnippet at 240 chars for desktop summaries and omits it for mobile and full views', async () => {
    const longMarkdown = `# Heading\n\n**Bold** details with [link](https://example.com) ${'extra '.repeat(80)}`
    const item = record(longMarkdown)

    const [desktopSummary] = await botItemViewsFromRows(deps, [item], emptyRows(item), true, true)
    expect(desktopSummary!.description).toBeNull()
    expect(desktopSummary!.descriptionSnippet).toBeDefined()
    expect(desktopSummary!.descriptionSnippet!.startsWith('Heading Bold details with link')).toBe(
      true
    )
    expect(desktopSummary!.descriptionSnippet!.length).toBeLessThanOrEqual(240)

    const [mobileSummary] = await botItemViewsFromRows(deps, [item], emptyRows(item), true, false)
    expect(mobileSummary!.description).toBeNull()
    expect(mobileSummary!.descriptionSnippet).toBeUndefined()

    const [fullView] = await botItemViewsFromRows(deps, [item], emptyRows(item), false, true)
    expect(fullView!.description).toBe(longMarkdown)
    expect(fullView!.descriptionSnippet).toBeUndefined()

    const calls: boolean[] = []
    const makeContext = (clientKind: RpcContext['clientKind']): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerViews only reads clientKind and runtime.botItems/bots.
      ({
        clientKind,
        runtime: {
          bots: { list: () => [] },
          botItems: {
            views: async (
              records: readonly BotItemRecord[],
              summary = false,
              _withWaitingAsks = false,
              _viewer?: string,
              _includeLinks = true,
              includeDescriptionSnippet = false
            ) => {
              calls.push(includeDescriptionSnippet)
              return botItemViewsFromRows(
                deps,
                records,
                emptyRows(records[0]!),
                summary,
                includeDescriptionSnippet
              )
            }
          }
        }
      }) as unknown as RpcContext

    const [desktop] = await ownerViews(makeContext(undefined), 'bot-1', [item], true)
    const [mobile] = await ownerViews(makeContext('mobile'), 'bot-1', [item], true)
    const [needsYouViews] = await ownerViews(makeContext(undefined), 'bot-1', [item], true, false)
    expect(calls).toEqual([true, false, false])
    expect(desktop!.descriptionSnippet?.length).toBeLessThanOrEqual(240)
    expect(mobile!.descriptionSnippet).toBeUndefined()
    expect(needsYouViews!.descriptionSnippet).toBeUndefined()
  })

  it('omits descriptionSnippet on needsYouOnly list reads', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: AGENT.botId,
        chatId: AGENT.chatId,
        source: { kind: 'home', title: null },
        title: 'Choose target window',
        description: 'Detailed release rollout description that should not flow to needsYouOnly.',
        status: 'working',
        links: []
      },
      AGENT,
      NOW
    )
    store.set(uid, { status: 'needs_you', comment: 'Ship today?' }, AGENT, NOW + 1000)

    const seenSnippetFlags: boolean[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listOwnerItems only reads bots.list, botItems.store, and botItems.views on runtime.
    const context = {
      runtime: {
        bots: { assertEnabled: () => {}, list: () => [] },
        botItems: {
          store: () => store,
          views: async (
            records: readonly BotItemRecord[],
            summary = false,
            withWaitingAsks = false,
            viewer?: string,
            includeLinks = true,
            includeDescriptionSnippet = false
          ) => {
            seenSnippetFlags.push(includeDescriptionSnippet)
            const rows = store.viewRows(
              records.map((entry) => entry.uid),
              withWaitingAsks,
              viewer,
              includeLinks
            )
            return botItemViewsFromRows(deps, records, rows, summary, includeDescriptionSnippet)
          }
        }
      }
    } as unknown as RpcContext

    const read = await listOwnerItems(
      { botId: AGENT.botId, summary: true, needsYouOnly: true },
      context
    )
    expect(seenSnippetFlags).toEqual([false])
    expect(read.items).toHaveLength(1)
    expect(read.items[0]!.description).toBeNull()
    expect(read.items[0]!.descriptionSnippet).toBeUndefined()
  })

  it('names who asked an open question after the item is handed on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-views-'))
    tempDirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    stores.push(store)
    const source = { kind: 'home', title: null } as const
    const { uid } = store.add(
      {
        ownerBotId: AGENT.botId,
        chatId: AGENT.chatId,
        source,
        title: 'Pick a hall',
        status: 'working',
        links: []
      },
      AGENT,
      NOW
    )
    store.set(uid, { status: 'needs_you', comment: 'Which hall?' }, AGENT, NOW + 1000)
    const next = { kind: 'bot', botId: 'next', name: 'Next', chatId: 'next-chat', source } as const
    store.reassign(uid, next, OWNER, { fromBotId: AGENT.botId }, NOW + 2000)
    const [view] = await botItemViewsFromRows(
      deps,
      [store.get(uid)!],
      store.viewRows([uid]),
      true,
      true
    )
    expect(view!.owner.botId).toBe('next')
    expect(view!.question?.asked).toEqual({ actor: AGENT, at: NOW + 1000 })
  })

  it('marks a multi-question Needs you ask as partiallyAnswered only when an earlier owner comment answered a line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-views-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(dbPath)
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: AGENT.botId,
        chatId: AGENT.chatId,
        source: { kind: 'home', title: null },
        title: 'Two-part release check',
        status: 'working',
        links: []
      },
      AGENT,
      NOW
    )
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'Merge wording?', options: [{ label: 'Merge' }, { label: 'Hold' }] },
            { prompt: 'Tag build?', options: [{ label: 'Tag' }, { label: 'Wait' }] }
          ]
        }
      },
      AGENT,
      NOW + 1000
    )
    const askedEventId = store.get(uid)!.questionEvent!

    // Fresh ask and ask with only a plain comment are not partially answered.
    const [fresh] = await botItemViewsFromRows(
      deps,
      [store.get(uid)!],
      store.viewRows([uid]),
      true,
      true
    )
    expect(fresh!.question?.partiallyAnswered).toBeUndefined()

    store.ownerComment(uid, 'Checking now', OWNER, [], NOW + 1500, undefined, undefined, true)
    const [afterPlain] = await botItemViewsFromRows(
      deps,
      [store.get(uid)!],
      store.viewRows([uid]),
      true,
      true
    )
    expect(afterPlain!.question?.partiallyAnswered).toBeUndefined()

    // Owner comment answering line 1 while the multi-question ask stays active flags partiallyAnswered.
    store.ownerComment(
      uid,
      'Merge wording? → Merge',
      OWNER,
      [],
      NOW + 2000,
      undefined,
      askedEventId
    )
    const raw = new DatabaseSync(dbPath)
    try {
      raw
        .prepare("UPDATE items SET status = 'needs_you', question_event = ? WHERE uid = ?")
        .run(askedEventId, uid)
    } finally {
      raw.close()
    }
    const [partial] = await botItemViewsFromRows(
      deps,
      [store.get(uid)!],
      store.viewRows([uid]),
      true,
      true
    )
    expect(partial!.question?.partiallyAnswered).toBe(true)
  })
})
