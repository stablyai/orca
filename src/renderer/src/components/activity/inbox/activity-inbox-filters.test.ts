import { describe, expect, it } from 'vitest'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  filterActivityInboxEntries,
  matchesActivityInboxSearch,
  matchesActivityInboxSourceFilter,
  matchesActivityInboxStatusFilter
} from './activity-inbox-filters'
import { keptListedOnOpen, needsActivityInboxAttention } from './activity-inbox-entry-state'

function makeAgentEntry(
  overrides: {
    state?: 'done' | 'waiting' | 'blocked'
    outcome?: 'success' | 'failure'
    paneTitle?: string
    responsePreview?: string
    branch?: string
    displayName?: string
    ask?: boolean
    todo?: true
    read?: boolean
    botName?: string
  } = {}
): ActivityInboxEntry {
  const state = overrides.state ?? 'done'
  const paneEntry = {
    state,
    prompt: 'Check build logs',
    updatedAt: 1_000,
    stateStartedAt: 900,
    agentType: 'claude' as const,
    paneKey: 'tab-1:leaf-1',
    terminalTitle: 'claude',
    stateHistory: [],
    ...(overrides.outcome
      ? {
          mainAgent: {
            state: 'done' as const,
            outcome: overrides.outcome,
            stateStartedAt: 900
          }
        }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the filters read.
  const thread = {
    paneKey: 'tab-1:leaf-1',
    paneTitle: overrides.paneTitle ?? 'PR 55196 stable QA lead',
    worktree: {
      id: 'repo::wt',
      repoId: 'repo',
      path: '/tmp/wt',
      branch: overrides.branch ?? 'qa-pr-55196-mac-stable-qg',
      displayName: overrides.displayName ?? 'qa-pr-55196-mac-stable-qg'
    },
    repo: null,
    tab: { id: 'tab-1', title: overrides.paneTitle ?? 'PR 55196 stable QA lead' },
    agentType: 'claude' as const,
    currentAgentState: state === 'done' ? null : state,
    currentAgentEntry: state === 'done' ? null : paneEntry,
    paneEntry,
    responsePreview: overrides.responsePreview ?? 'The seeded chat is running on the Linux host.',
    latestTimestamp: 1_000,
    latestEvent: null,
    events: [],
    unread: !(overrides.read ?? false)
  } as unknown as AgentPaneThread

  return {
    kind: 'agent',
    key: 'agent:tab-1:leaf-1',
    at: 1_000,
    thread,
    ask: overrides.ask ?? false,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {}),
    bot: overrides.botName
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test fixture holding only the fields the inbox filters read.
        ({ id: 'bot-1', hostId: 'local', name: overrides.botName } as NonNullable<
          Extract<ActivityInboxEntry, { kind: 'agent' }>['bot']
        >)
      : null
  }
}

describe('matchesActivityInboxSourceFilter', () => {
  it('separates bot rows (items, access requests, bot chats) from regular agent threads', () => {
    const regularAgent = makeAgentEntry({ state: 'done' })
    const botChat = makeAgentEntry({ state: 'done', outcome: 'failure', botName: 'QA Bot' })
    const botItem = makeItemEntry('item:1')
    const accessRequest = makeAccessEntry()

    expect(matchesActivityInboxSourceFilter(regularAgent, 'all')).toBe(true)
    expect(matchesActivityInboxSourceFilter(botChat, 'all')).toBe(true)
    expect(matchesActivityInboxSourceFilter(botItem, 'all')).toBe(true)
    expect(matchesActivityInboxSourceFilter(accessRequest, 'all')).toBe(true)

    expect(matchesActivityInboxSourceFilter(regularAgent, 'bots')).toBe(false)
    expect(matchesActivityInboxSourceFilter(botChat, 'bots')).toBe(true)
    expect(matchesActivityInboxSourceFilter(botItem, 'bots')).toBe(true)
    expect(matchesActivityInboxSourceFilter(accessRequest, 'bots')).toBe(true)

    expect(matchesActivityInboxSourceFilter(regularAgent, 'agents')).toBe(true)
    expect(matchesActivityInboxSourceFilter(botChat, 'agents')).toBe(false)
    expect(matchesActivityInboxSourceFilter(botItem, 'agents')).toBe(false)
    expect(matchesActivityInboxSourceFilter(accessRequest, 'agents')).toBe(false)
  })
})

describe('matchesActivityInboxStatusFilter', () => {
  it('matches all entries for "all"', () => {
    const done = makeAgentEntry({ state: 'done' })
    const failed = makeAgentEntry({ state: 'done', outcome: 'failure' })
    const waiting = makeAgentEntry({ state: 'waiting', ask: true, todo: true })
    expect(matchesActivityInboxStatusFilter(done, 'all')).toBe(true)
    expect(matchesActivityInboxStatusFilter(failed, 'all')).toBe(true)
    expect(matchesActivityInboxStatusFilter(waiting, 'all')).toBe(true)
  })

  it('distinguishes done, failed, and attention agent rows', () => {
    const done = makeAgentEntry({ state: 'done' })
    const failed = makeAgentEntry({ state: 'done', outcome: 'failure' })
    const waiting = makeAgentEntry({ state: 'waiting', ask: true, todo: true })

    expect(matchesActivityInboxStatusFilter(done, 'done')).toBe(true)
    expect(matchesActivityInboxStatusFilter(done, 'failed')).toBe(false)
    expect(matchesActivityInboxStatusFilter(done, 'attention')).toBe(false)

    expect(matchesActivityInboxStatusFilter(failed, 'failed')).toBe(true)
    expect(matchesActivityInboxStatusFilter(failed, 'done')).toBe(false)
    expect(matchesActivityInboxStatusFilter(failed, 'attention')).toBe(false)

    expect(matchesActivityInboxStatusFilter(waiting, 'attention')).toBe(true)
    expect(matchesActivityInboxStatusFilter(waiting, 'done')).toBe(false)
    expect(matchesActivityInboxStatusFilter(waiting, 'failed')).toBe(false)
  })

  it('classifies bot items and access requests under attention', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the filters read.
    const itemEntry = {
      kind: 'item',
      key: 'item:1',
      at: 1_000,
      read: false,
      bot: { id: 'bot-1', hostId: 'local', name: 'Eng - Jeff Dean' },
      item: { uid: 'u1', number: 42, title: 'Review PR #42', lastActivityAt: 1_000 }
    } as unknown as ActivityInboxEntry
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the filters read.
    const accessEntry = {
      kind: 'access',
      key: 'access:1',
      at: 1_000,
      bot: null,
      request: {
        hostId: 'local',
        requestId: 'r1',
        botId: 'bot-1',
        source: 'slack',
        createdAt: 1_000,
        expiresAt: 2_000,
        requester: { name: 'Brennan', handle: 'brennan' }
      }
    } as unknown as ActivityInboxEntry

    expect(matchesActivityInboxStatusFilter(itemEntry, 'attention')).toBe(true)
    expect(matchesActivityInboxStatusFilter(itemEntry, 'done')).toBe(false)
    expect(matchesActivityInboxStatusFilter(accessEntry, 'attention')).toBe(true)
    expect(matchesActivityInboxStatusFilter(accessEntry, 'failed')).toBe(false)
  })
})

describe('matchesActivityInboxSearch', () => {
  it('matches case-insensitively across title, preview, branch, and bot name', () => {
    const entry = makeAgentEntry({
      paneTitle: 'PR 55196 stable QA lead',
      responsePreview: 'The seeded chat is running on the Linux host.',
      branch: 'qa-pr-55196-mac-stable-qg',
      botName: 'QA Bot'
    })

    expect(matchesActivityInboxSearch(entry, '')).toBe(true)
    expect(matchesActivityInboxSearch(entry, '55196')).toBe(true)
    expect(matchesActivityInboxSearch(entry, 'linux host')).toBe(true)
    expect(matchesActivityInboxSearch(entry, 'mac-stable')).toBe(true)
    expect(matchesActivityInboxSearch(entry, 'qa bot')).toBe(true)
    expect(matchesActivityInboxSearch(entry, 'unrelated-term')).toBe(false)
  })

  it('finds a worktree whose stored (NFD) name is typed composed (NFC)', () => {
    const nfdName = '한글폴더'.normalize('NFD')
    const entry = makeAgentEntry({
      displayName: nfdName,
      branch: nfdName
    })

    expect(matchesActivityInboxSearch(entry, '한글폴더')).toBe(true)
    expect(matchesActivityInboxSearch(entry, nfdName)).toBe(true)
    expect(matchesActivityInboxSearch(entry, 'unrelated-term')).toBe(false)
  })
})

function makeItemEntry(
  key: string,
  overrides: { read?: boolean; todo?: true; gone?: true } = {}
): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the filters read.
  return {
    kind: 'item',
    key,
    at: 1_000,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {}),
    ...(overrides.gone ? { gone: true } : {}),
    bot: { id: 'bot-1', hostId: 'local', name: 'Seeded bot' },
    item: { uid: key, number: 7, title: 'Seeded item', lastActivityAt: 1_000 }
  } as unknown as ActivityInboxEntry
}

function makeAccessEntry(overrides: { gone?: true } = {}): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the filters read.
  return {
    kind: 'access',
    key: 'access:1',
    at: 1_000,
    bot: null,
    ...(overrides.gone ? { gone: true } : {}),
    request: {
      hostId: 'local',
      requestId: 'r1',
      botId: 'bot-1',
      source: 'slack',
      createdAt: 1_000,
      expiresAt: 2_000,
      requester: { name: 'Seeded requester', handle: 'seeded' }
    }
  } as unknown as ActivityInboxEntry
}

const unreadsOnly = (
  entries: readonly ActivityInboxEntry[],
  kept: ReadonlySet<string> = new Set()
): string[] =>
  filterActivityInboxEntries(entries, {
    unreadsOnly: true,
    keptWhileUnreadsOnly: kept,
    statusFilter: 'all',
    searchQuery: ''
  }).map((entry) => entry.key)

describe('needsActivityInboxAttention', () => {
  it("keeps a bot's Needs you item, read or not, as its Home counts it", () => {
    expect(needsActivityInboxAttention(makeItemEntry('item:unread'))).toBe(true)
    expect(needsActivityInboxAttention(makeItemEntry('item:read', { read: true }))).toBe(true)
    expect(
      needsActivityInboxAttention(makeItemEntry('item:legacy', { read: true, todo: true }))
    ).toBe(true)
  })

  it('keeps to-dos and unread news, and lets read news go', () => {
    expect(needsActivityInboxAttention(makeAccessEntry())).toBe(true)
    expect(
      needsActivityInboxAttention(
        makeAgentEntry({ state: 'waiting', ask: true, todo: true, read: true })
      )
    ).toBe(true)
    expect(needsActivityInboxAttention(makeAgentEntry({ state: 'done' }))).toBe(true)
    expect(needsActivityInboxAttention(makeAgentEntry({ state: 'done', read: true }))).toBe(false)
  })
})

describe('filterActivityInboxEntries', () => {
  it('lists every Needs you item under Unreads, read ones too, and drops read outcomes', () => {
    const entries = [
      makeItemEntry('item:unread'),
      makeItemEntry('item:read', { read: true }),
      makeItemEntry('item:legacy', { read: true, todo: true }),
      makeAgentEntry({ state: 'done', read: true }),
      makeAccessEntry()
    ]
    expect(unreadsOnly(entries)).toEqual(['item:unread', 'item:read', 'item:legacy', 'access:1'])
  })

  it('keeps a blocked agent and an unread outcome under Unreads', () => {
    const blocked = {
      ...makeAgentEntry({ state: 'blocked', ask: true, todo: true, read: true }),
      key: 'agent:blocked'
    }
    const outcome = { ...makeAgentEntry({ state: 'done' }), key: 'agent:outcome' }
    expect(unreadsOnly([blocked, outcome])).toEqual(['agent:blocked', 'agent:outcome'])
  })

  it('drops a gone row under Unreads unless it was opened there this visit', () => {
    const goneItem = makeItemEntry('item:gone', { read: true, gone: true })
    const goneUnread = makeItemEntry('item:gone-unread', { gone: true })
    const goneAccess = makeAccessEntry({ gone: true })
    expect(unreadsOnly([goneItem, goneUnread, goneAccess])).toEqual([])
    expect(unreadsOnly([goneItem, goneUnread], new Set(['item:gone']))).toEqual(['item:gone'])
    // A read outcome kept this visit stays too.
    const readOutcome = makeAgentEntry({ state: 'done', read: true })
    expect(unreadsOnly([readOutcome], new Set([readOutcome.key]))).toEqual([readOutcome.key])
  })

  it('lists everything with Unreads off', () => {
    const entries = [
      makeItemEntry('item:read', { read: true }),
      makeItemEntry('item:gone', { read: true, gone: true }),
      makeAgentEntry({ state: 'done', read: true })
    ]
    expect(
      filterActivityInboxEntries(entries, {
        unreadsOnly: false,
        keptWhileUnreadsOnly: new Set(),
        statusFilter: 'all',
        searchQuery: ''
      })
    ).toHaveLength(3)
  })

  it('combines sourceFilter with statusFilter, unreadsOnly, and searchQuery via AND', () => {
    const regularDoneMatch = {
      ...makeAgentEntry({ state: 'done', paneTitle: 'Deploy pipeline' }),
      key: 'agent:regular-done-deploy'
    }
    const regularDoneOther = {
      ...makeAgentEntry({ state: 'done', paneTitle: 'Docs cleanup' }),
      key: 'agent:regular-done-docs'
    }
    const regularReadMatch = {
      ...makeAgentEntry({ state: 'done', read: true, paneTitle: 'Deploy pipeline' }),
      key: 'agent:regular-read-deploy'
    }
    const regularFailedMatch = {
      ...makeAgentEntry({ state: 'done', outcome: 'failure', paneTitle: 'Deploy pipeline' }),
      key: 'agent:regular-failed-deploy'
    }
    const botFailedMatch = {
      ...makeAgentEntry({
        state: 'done',
        outcome: 'failure',
        botName: 'Release Bot',
        paneTitle: 'Deploy pipeline'
      }),
      key: 'agent:bot-failed-deploy'
    }
    const botFailedOther = {
      ...makeAgentEntry({
        state: 'done',
        outcome: 'failure',
        botName: 'Release Bot',
        paneTitle: 'Nightly backup'
      }),
      key: 'agent:bot-failed-backup'
    }
    const botWaitingMatch = {
      ...makeAgentEntry({
        state: 'waiting',
        ask: true,
        todo: true,
        botName: 'Release Bot',
        paneTitle: 'Deploy pipeline',
        responsePreview: 'Awaiting approval for release.'
      }),
      key: 'agent:bot-waiting-deploy'
    }
    const botItem = makeItemEntry('item:bot-needs-you')
    const access = makeAccessEntry()
    const entries = [
      regularDoneMatch,
      regularDoneOther,
      regularReadMatch,
      regularFailedMatch,
      botFailedMatch,
      botFailedOther,
      botWaitingMatch,
      botItem,
      access
    ]

    expect(
      filterActivityInboxEntries(entries, {
        unreadsOnly: false,
        keptWhileUnreadsOnly: new Set(),
        sourceFilter: 'bots',
        statusFilter: 'failed',
        searchQuery: 'deploy'
      }).map((entry) => entry.key)
    ).toEqual(['agent:bot-failed-deploy'])

    expect(
      filterActivityInboxEntries(entries, {
        unreadsOnly: true,
        keptWhileUnreadsOnly: new Set(),
        sourceFilter: 'agents',
        statusFilter: 'done',
        searchQuery: 'deploy'
      }).map((entry) => entry.key)
    ).toEqual(['agent:regular-done-deploy'])

    expect(
      filterActivityInboxEntries(entries, {
        unreadsOnly: false,
        keptWhileUnreadsOnly: new Set(),
        sourceFilter: 'bots',
        statusFilter: 'attention',
        searchQuery: 'seeded'
      }).map((entry) => entry.key)
    ).toEqual(['item:bot-needs-you', 'access:1'])
  })
})

describe('keptListedOnOpen', () => {
  // Opened under Unreads, then answered in its popover: the row is gone, and only being kept holds it listed.
  const shownOnceGone = (opened: ActivityInboxEntry): string[] => {
    const gone: ActivityInboxEntry = { ...opened, gone: true }
    return unreadsOnly([gone], new Set(keptListedOnOpen(opened)))
  }

  it('keeps an opened bot item listed once answered, whether it was read or not', () => {
    expect(shownOnceGone(makeItemEntry('item:read', { read: true }))).toEqual(['item:read'])
    expect(shownOnceGone(makeItemEntry('item:unread'))).toEqual(['item:unread'])
    expect(shownOnceGone(makeItemEntry('item:legacy', { read: true, todo: true }))).toEqual([
      'item:legacy'
    ])
  })

  it('keeps an opened agent listed, and no access request', () => {
    const agent = makeAgentEntry({ state: 'waiting', ask: true, todo: true, read: true })
    expect(keptListedOnOpen(agent)).toEqual([agent.key])
    expect(shownOnceGone(agent)).toEqual([agent.key])
    expect(keptListedOnOpen(makeAccessEntry())).toEqual([])
  })
})
