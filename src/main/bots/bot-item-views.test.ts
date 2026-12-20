import { describe, expect, it } from 'vitest'
import { BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT } from '../../shared/bots/bot-item-description-snippet'
import { botItemViewsFromRows, type BotItemViewDeps } from './bot-item-views'
import type { BotItemRecord } from './bot-items-schema'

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

describe('botItemViewsFromRows summary descriptionSnippet', () => {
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

  it('includes a capped plain-text descriptionSnippet and nulls description when summary=true', async () => {
    const longMarkdown = `# Heading\n\n**Bold** details with [link](https://example.com) ${'extra '.repeat(80)}`
    const item = record(longMarkdown)
    const [summaryView] = await botItemViewsFromRows(deps, [item], emptyRows(item), true)
    expect(summaryView!.description).toBeNull()
    expect(summaryView!.descriptionSnippet).toBeDefined()
    expect(summaryView!.descriptionSnippet!.startsWith('Heading Bold details with link')).toBe(true)
    expect(summaryView!.descriptionSnippet!.length).toBeLessThanOrEqual(
      BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT
    )

    const [fullView] = await botItemViewsFromRows(deps, [item], emptyRows(item), false)
    expect(fullView!.description).toBe(longMarkdown)
    expect(fullView!.descriptionSnippet).toBeUndefined()
  })
})
