import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  projectHostOwnedSettings,
  resolveHostOwnedSetting,
  settingScope
} from '../../../../shared/settings/host-owned-settings'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { forgetIdleAgentSessionRecord } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { AgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { deleteChatHistoryOfDeletedWorkspaces } from './deleted-workspace-chat-history'
import { sweepIdleClosedNativeChats } from './idle-native-chats'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-06-20T12:00:00.000Z')

const host = vi.hoisted(() => ({
  deps: {
    store: {
      readOnly: false,
      listRecords: vi.fn<() => AgentSessionRecord[]>(() => []),
      isSessionExplicitlyClosed: vi.fn<(id: string) => boolean>(() => true),
      forgetIdleChat: vi.fn(
        async (
          _forget: { sessionId: string; idleBefore: number },
          should: () => Promise<boolean>
        ) => should()
      )
    }
  },
  serialize: (_sessionId: string, work: () => Promise<boolean>) => work(),
  hasSession: vi.fn<(id: string) => boolean>(() => false),
  isSessionTabVisible: vi.fn<(id: string) => boolean>(() => false),
  mutations: { removeStatus: vi.fn() }
}))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

afterEach(() => {
  vi.restoreAllMocks()
  host.deps.store.listRecords.mockReturnValue([])
  host.deps.store.isSessionExplicitlyClosed.mockReturnValue(true)
  host.deps.store.forgetIdleChat.mockClear()
  host.hasSession.mockReturnValue(false)
  host.isSessionTabVisible.mockReturnValue(false)
  host.mutations.removeStatus.mockClear()
})

function makeRecord(
  sessionId: string,
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const createdAt = NOW - 10 * DAY_MS
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with the record fields read by idle-native-chats.
  return {
    sessionId,
    provider: 'claude',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: composeWorktreeId('repo-1', '/repo/main'),
      workspaceKind: 'git-worktree'
    },
    lease: { claimStatus: 'released', unreconciled: false, handoffStage: null },
    createdAt,
    updatedAt: createdAt,
    ...overrides
  } as unknown as AgentSessionRecord
}

function makeStore(settings: Record<string, unknown>, bots: unknown[] = []): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double covering only methods read by idle retention.
  return {
    getSettings: () => settings,
    getBots: () => bots,
    getBotsIncludingPending: () => bots,
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({})
  } as unknown as RuntimeStore
}

it('forgets only explicitly closed idle local chats across worktree, folder, and WSL locations while keeping protected and active chats', async () => {
  const closedSet = new Set([
    'eligible-worktree',
    'eligible-folder',
    'eligible-wsl',
    'recent-turn',
    'recently-reopened',
    'open-turn',
    'unreleased-lease',
    'remote-host',
    'owner-bot-home',
    'teammate-bot-home',
    'bot-group-member-g1-b1',
    'teammate-tab'
  ])
  host.deps.store.isSessionExplicitlyClosed.mockImplementation((id) => closedSet.has(id))
  const bots = [
    {
      id: 'bot-1',
      chatSessionId: 'owner-bot-home',
      shares: [
        {
          kind: 'account',
          accountId: 'acct-1',
          acceptedAt: NOW - 20 * DAY_MS,
          homeSessionId: 'teammate-bot-home'
        }
      ]
    }
  ]
  const store = makeStore({ deleteIdleOrcaChatsAfterDays: 7 }, bots)
  const records = [
    makeRecord('eligible-worktree'),
    makeRecord('eligible-folder', {
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'folder:fw-1',
        workspaceKind: 'folder'
      }
    }),
    makeRecord('eligible-wsl', {
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: 'Ubuntu',
        workspaceId: 'folder:fw-wsl',
        workspaceKind: 'folder'
      }
    }),
    makeRecord('visible-or-background-tab'),
    makeRecord('recent-turn', { lastTurn: { at: NOW - 2 * DAY_MS, state: 'settled' } }),
    makeRecord('recently-reopened', { reopenedAt: NOW - DAY_MS }),
    makeRecord('open-turn', { lastTurn: { at: NOW - 10 * DAY_MS, state: 'open' } }),
    makeRecord('unreleased-lease', {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow lease fixture.
      lease: {
        claimStatus: 'live',
        unreconciled: false,
        handoffStage: null
      } as AgentSessionRecord['lease']
    }),
    makeRecord('remote-host', {
      location: {
        executionHostId: 'ssh:remote-1',
        wslDistro: null,
        workspaceId: 'folder:fw-remote',
        workspaceKind: 'folder'
      }
    }),
    makeRecord('owner-bot-home'),
    makeRecord('teammate-bot-home'),
    makeRecord('bot-group-member-g1-b1'),
    makeRecord('teammate-tab')
  ]

  const result = await sweepIdleClosedNativeChats({
    store,
    now: () => NOW,
    listNativeChats: () => records,
    isExplicitlyClosed: (id) => closedSet.has(id),
    isTeammateHeld: (id) => id === 'teammate-tab'
  })

  expect(result.deleted).toBe(3)
  const forgottenIds = host.deps.store.forgetIdleChat.mock.calls.map(([arg]) => arg.sessionId)
  expect(forgottenIds.sort()).toEqual(['eligible-folder', 'eligible-worktree', 'eligible-wsl'])
  expect(host.deps.store.forgetIdleChat.mock.calls[0]?.[0].idleBefore).toBe(NOW - 7 * DAY_MS)
})

it('skips every chat when retention is disabled or tab backfill has not proven explicit close', async () => {
  const storeOff = makeStore({ deleteIdleOrcaChatsAfterDays: 0 })
  const record = makeRecord('old-closed')
  expect(
    (
      await sweepIdleClosedNativeChats({
        store: storeOff,
        now: () => NOW,
        listNativeChats: () => [record],
        isExplicitlyClosed: () => true
      })
    ).deleted
  ).toBe(0)

  const storeOn = makeStore({ deleteIdleOrcaChatsAfterDays: 7 })
  expect(
    (
      await sweepIdleClosedNativeChats({
        store: storeOn,
        now: () => NOW,
        listNativeChats: () => [record],
        isExplicitlyClosed: () => false
      })
    ).deleted
  ).toBe(0)
  expect(host.deps.store.forgetIdleChat).not.toHaveBeenCalled()
})

it('forgets newest idle chats first, stops on budget, and marks pending work for resume', async () => {
  const older = makeRecord('chat-1', { createdAt: NOW - 15 * DAY_MS })
  const newer = makeRecord('chat-2', { createdAt: NOW - 10 * DAY_MS })
  const store = makeStore({ deleteIdleOrcaChatsAfterDays: 7 })
  const result = await sweepIdleClosedNativeChats({
    store,
    now: () => NOW,
    budgetEndsAt: 0,
    listNativeChats: () => [older, newer],
    isExplicitlyClosed: () => true
  })

  expect(result.deleted).toBe(1)
  expect(result.resumeAfter).toBe('chat-2')
  expect(host.deps.store.forgetIdleChat.mock.calls.map(([arg]) => arg.sessionId)).toEqual([
    'chat-2'
  ])
})

it('runs idle retention for folder-only hosts without deleted-workspace flags, but skips it during deleted-workspace backfill', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const record = makeRecord('live-folder-idle', {
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'folder:fw-live',
      workspaceKind: 'folder'
    }
  })
  host.deps.store.listRecords.mockReturnValue([record])
  host.deps.store.isSessionExplicitlyClosed.mockReturnValue(true)
  const store = makeStore({
    workspaceDir: '',
    nestWorkspaces: true,
    deleteOrcaChatsWithWorkspace: false,
    deleteAgentTranscriptsWithWorkspace: false,
    deleteIdleOrcaChatsAfterDays: 7
  })
  const signal = new AbortController().signal

  const backfill = await deleteChatHistoryOfDeletedWorkspaces(
    store,
    signal,
    new Set(['live-folder-idle']),
    { skipIdleRetention: true }
  )
  expect(backfill.orcaChats.deleted).toBe(0)

  const swept = await deleteChatHistoryOfDeletedWorkspaces(store, signal)
  expect(swept.orcaChats.deleted).toBe(1)
  expect(host.deps.store.forgetIdleChat).toHaveBeenCalledTimes(1)
})

it('declares deleteIdleOrcaChatsAfterDays as host-owned with 0 default and non-negative integer validation', () => {
  expect(settingScope('deleteIdleOrcaChatsAfterDays')).toBe('host')
  expect(resolveHostOwnedSetting({}, 'deleteIdleOrcaChatsAfterDays')).toBe(0)
  expect(
    resolveHostOwnedSetting({ deleteIdleOrcaChatsAfterDays: 30 }, 'deleteIdleOrcaChatsAfterDays')
  ).toBe(30)

  const projectedDefault = projectHostOwnedSettings({})
  expect(projectedDefault.deleteIdleOrcaChatsAfterDays).toBe(0)
  expect(projectedDefault.hostSettingWrites).toContain('deleteIdleOrcaChatsAfterDays')

  expect(SettingsUpdate.parse({ deleteIdleOrcaChatsAfterDays: 14 })).toEqual({
    deleteIdleOrcaChatsAfterDays: 14
  })
  expect(() => SettingsUpdate.parse({ deleteIdleOrcaChatsAfterDays: -1 })).toThrow()
  expect(() => SettingsUpdate.parse({ deleteIdleOrcaChatsAfterDays: 1.5 })).toThrow()
})

it('carries an idle continuation cursor past retained candidates when budget runs out', async () => {
  const newestRetained = makeRecord('chat-3', { createdAt: NOW - 10 * DAY_MS })
  const olderEligible = makeRecord('chat-1', { createdAt: NOW - 15 * DAY_MS })
  const store = makeStore({ deleteIdleOrcaChatsAfterDays: 7 })
  host.deps.store.forgetIdleChat.mockImplementationOnce(async () => false)

  const firstPass = await sweepIdleClosedNativeChats({
    store,
    now: () => NOW,
    budgetEndsAt: 0,
    listNativeChats: () => [olderEligible, newestRetained],
    isExplicitlyClosed: () => true
  })

  expect(firstPass.deleted).toBe(0)
  expect(firstPass.idleResumeAfter).toEqual({
    createdAt: newestRetained.createdAt,
    sessionId: newestRetained.sessionId
  })

  const secondPass = await sweepIdleClosedNativeChats({
    store,
    now: () => NOW,
    budgetEndsAt: 0,
    resumeAfter: firstPass.idleResumeAfter,
    listNativeChats: () => [olderEligible, newestRetained],
    isExplicitlyClosed: () => true
  })

  expect(secondPass.deleted).toBe(1)
  expect(secondPass.idleResumeAfter).toBeUndefined()
  expect(host.deps.store.forgetIdleChat.mock.calls.map(([arg]) => arg.sessionId)).toEqual([
    'chat-3',
    'chat-1'
  ])
})

it('rejects a candidate reopened after listing both in callback re-read and at commit time', async () => {
  const listed = makeRecord('reopened-after-list')
  const reopened = makeRecord('reopened-after-list', { reopenedAt: NOW - DAY_MS })
  const store = makeStore({ deleteIdleOrcaChatsAfterDays: 7 })

  const swept = await sweepIdleClosedNativeChats({
    store,
    now: () => NOW,
    listNativeChats: () => [listed],
    getRecord: () => reopened,
    isExplicitlyClosed: () => true
  })
  expect(swept.deleted).toBe(0)
  expect(host.deps.store.forgetIdleChat).not.toHaveBeenCalled()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store state for direct commit-time writer check.
  const state = {
    records: new Map([[reopened.sessionId, reopened]]),
    unreadableRecords: new Set<string>(),
    sessionTabs: null
  } as unknown as AgentSessionStoreState
  expect(
    forgetIdleAgentSessionRecord(
      state,
      { sessionId: reopened.sessionId, location: reopened.location, idleBefore: NOW - 7 * DAY_MS },
      []
    )
  ).toBe(false)
  expect(state.records.has(reopened.sessionId)).toBe(true)
})

it('protects a committed /clear predecessor at commit time while its successor still survives', () => {
  const successor = makeRecord('clear-successor', { createdAt: NOW - 2 * DAY_MS })
  const predecessor = makeRecord('clear-predecessor', {
    createdAt: NOW - 15 * DAY_MS,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the fields read by clearSuccessor.
    conversationCommand: {
      command: 'clear',
      phase: 'committed',
      replacementSessionId: successor.sessionId
    } as AgentSessionRecord['conversationCommand']
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow store state for direct commit-time writer check.
  const state = {
    records: new Map([
      [predecessor.sessionId, predecessor],
      [successor.sessionId, successor]
    ]),
    unreadableRecords: new Set<string>(),
    sessionTabs: null
  } as unknown as AgentSessionStoreState

  expect(
    forgetIdleAgentSessionRecord(
      state,
      {
        sessionId: predecessor.sessionId,
        location: predecessor.location,
        idleBefore: NOW - 7 * DAY_MS
      },
      []
    )
  ).toBe(false)
  expect(state.records.has(predecessor.sessionId)).toBe(true)

  state.records.delete(successor.sessionId)
  expect(
    forgetIdleAgentSessionRecord(
      state,
      {
        sessionId: predecessor.sessionId,
        location: predecessor.location,
        idleBefore: NOW - 7 * DAY_MS
      },
      []
    )
  ).toBe(true)
  expect(state.records.has(predecessor.sessionId)).toBe(false)
})
