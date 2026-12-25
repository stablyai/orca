import { describe, expect, it } from 'vitest'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  filterActivityInboxEntries,
  matchesActivityInboxSearch,
  matchesActivityInboxStatusFilter
} from './activity-inbox-filters'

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
  popoverItemKey: string | null = null
): string[] =>
  filterActivityInboxEntries(entries, {
    unreadsOnly: true,
    popoverItemKey,
    statusFilter: 'all',
    searchQuery: ''
  }).map((entry) => entry.key)

describe('filterActivityInboxEntries', () => {
  it('filters read Needs you items and outcomes while preserving unmarkable to-dos', () => {
    const entries = [
      makeItemEntry('item:unread'),
      makeItemEntry('item:read', { read: true }),
      makeItemEntry('item:legacy', { read: true, todo: true }),
      makeAgentEntry({ state: 'done', read: true }),
      makeAccessEntry()
    ]
    expect(unreadsOnly(entries)).toEqual(['item:unread', 'item:legacy', 'access:1'])
  })

  it('releases read items as the popover switches and closes', () => {
    const entries = [
      makeItemEntry('item:a', { read: true }),
      makeItemEntry('item:b', { read: true })
    ]
    expect(unreadsOnly(entries, 'item:a')).toEqual(['item:a'])
    expect(unreadsOnly(entries, 'item:b')).toEqual(['item:b'])
    expect(unreadsOnly(entries)).toEqual([])
  })

  it('keeps a blocked agent and an unread outcome under Unreads', () => {
    const blocked = {
      ...makeAgentEntry({ state: 'blocked', ask: true, todo: true, read: true }),
      key: 'agent:blocked'
    }
    const outcome = { ...makeAgentEntry({ state: 'done' }), key: 'agent:outcome' }
    expect(unreadsOnly([blocked, outcome])).toEqual(['agent:blocked', 'agent:outcome'])
  })

  it('drops a gone row under Unreads unless it anchors the open popover', () => {
    const goneItem = makeItemEntry('item:gone', { read: true, gone: true })
    const goneUnread = makeItemEntry('item:gone-unread', { gone: true })
    const goneAccess = makeAccessEntry({ gone: true })
    expect(unreadsOnly([goneItem, goneUnread, goneAccess])).toEqual([])
    expect(unreadsOnly([goneItem, goneUnread], 'item:gone')).toEqual(['item:gone'])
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
        popoverItemKey: null,
        statusFilter: 'all',
        searchQuery: ''
      })
    ).toHaveLength(3)
  })
})
