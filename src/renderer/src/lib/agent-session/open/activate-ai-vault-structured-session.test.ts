import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const mocks = vi.hoisted(() => {
  const groups: readonly BotGroup[] = []
  return {
    groups,
    hasListedLocal: false,
    revision: 0,
    readBotGroups: vi.fn<() => readonly BotGroup[]>(),
    hasListedLocalBotGroups: vi.fn<() => boolean>(),
    whenLocalBotGroupsListed: vi.fn<() => Promise<boolean>>(),
    refreshBotHostGroups: vi.fn<(hostId: ExecutionHostId) => Promise<void>>(),
    openBotGroupRoom:
      vi.fn<
        (
          group: BotGroup,
          roomId: string,
          label: string,
          options?: { signal?: AbortSignal }
        ) => Promise<void>
      >(),
    openDesktopStructuredSessionInteraction: vi.fn(),
    showChatOpenUnavailable: vi.fn(),
    botThreadOpenRevision: vi.fn<() => number>(),
    cancelPendingBotThreadOpen: vi.fn(),
    toastError: vi.fn()
  }
})

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, info: vi.fn() }
}))
vi.mock('../../bot-group-catalog-snapshot', () => ({
  readBotGroups: mocks.readBotGroups,
  hasListedLocalBotGroups: mocks.hasListedLocalBotGroups
}))
vi.mock('../../bot-group-list', () => ({
  whenLocalBotGroupsListed: mocks.whenLocalBotGroupsListed,
  refreshBotHostGroups: mocks.refreshBotHostGroups
}))
vi.mock('../../bot-group-catalog', () => ({
  BotGroupRoomUnavailableError: class extends Error {
    constructor(
      message: string,
      readonly userNotified: boolean
    ) {
      super(message)
    }
  },
  openBotGroupRoom: mocks.openBotGroupRoom
}))
vi.mock('./open-existing-structured-session', () => ({
  openDesktopStructuredSessionInteraction: mocks.openDesktopStructuredSessionInteraction
}))
vi.mock('./chat-open-failure-toast', () => ({
  showChatOpenUnavailable: mocks.showChatOpenUnavailable
}))
vi.mock('./bot-thread-open-lifecycle', () => ({
  botThreadOpenRevision: mocks.botThreadOpenRevision,
  cancelPendingBotThreadOpen: mocks.cancelPendingBotThreadOpen
}))

import { BotGroupRoomUnavailableError } from '../../bot-group-catalog'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from './activate-ai-vault-structured-session'

function makeGroup(overrides: Partial<BotGroup> & Pick<BotGroup, 'id' | 'name'>): BotGroup {
  return {
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'crew',
    folderWorkspaceId: 'home-group-1',
    replyMode: { kind: 'mentions' },
    members: [],
    ...overrides
  }
}

function makeMember(sessionId: string): BotGroup['members'][number] {
  return {
    botId: 'bot-1',
    sessionId
  }
}

function makeDeps(overrides: { signal?: AbortSignal; unavailable?: (agent?: string) => void }) {
  return {
    ...structuredSessionOpenFeedback,
    ...(overrides.unavailable ? { unavailable: overrides.unavailable } : {}),
    activate: vi.fn(),
    tabs: vi.fn(() => []),
    refresh: vi.fn(async () => {}),
    reveal: vi.fn(async () => 'unreachable' as const),
    signal: overrides.signal
  }
}

describe('activateAiVaultStructuredSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.groups = []
    mocks.hasListedLocal = false
    mocks.revision = 0
    mocks.readBotGroups.mockImplementation(() => mocks.groups)
    mocks.hasListedLocalBotGroups.mockImplementation(() => mocks.hasListedLocal)
    mocks.botThreadOpenRevision.mockImplementation(() => mocks.revision)
    mocks.whenLocalBotGroupsListed.mockResolvedValue(true)
    mocks.refreshBotHostGroups.mockResolvedValue(undefined)
    mocks.openBotGroupRoom.mockResolvedValue(undefined)
    mocks.openDesktopStructuredSessionInteraction.mockResolvedValue({
      kind: 'opened',
      target: { worktreeId: 'repo::/w1', sessionId: 'chat-1' },
      tab: { id: 'tab-1' }
    })
  })

  it('opens an ordinary session via openDesktopStructuredSession without reading or refreshing group lists', async () => {
    const opened = await activateAiVaultStructuredSession({
      agent: 'claude',
      structuredSession: { workspaceId: 'repo::/w1', sessionId: 'chat-1' }
    })

    expect(opened).toBe(true)
    expect(mocks.openDesktopStructuredSessionInteraction).toHaveBeenCalledWith(
      {
        kind: 'history',
        structuredSession: { workspaceId: 'repo::/w1', sessionId: 'chat-1' },
        agent: 'claude'
      },
      expect.objectContaining({ target: undefined })
    )
    expect(mocks.readBotGroups).not.toHaveBeenCalled()
    expect(mocks.hasListedLocalBotGroups).not.toHaveBeenCalled()
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
  })

  it('opens a cached group member room immediately without loading or refreshing group lists', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-1')]
    })
    mocks.groups = [group]

    const opened = await activateAiVaultStructuredSession({
      structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-1' }
    })

    expect(opened).toBe(true)
    expect(mocks.cancelPendingBotThreadOpen).toHaveBeenCalledTimes(1)
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(group, 'group-1', 'Release Crew')
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('does not cancel pending thread open on fast path when options.deps.signal is provided', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-signal')]
    })
    mocks.groups = [group]
    const controller = new AbortController()

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-signal' }
      },
      {
        deps: makeDeps({ signal: controller.signal }),
        retry: async () => false
      }
    )

    expect(opened).toBe(true)
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(group, 'group-1', 'Release Crew', {
      signal: controller.signal
    })
    expect(mocks.cancelPendingBotThreadOpen).not.toHaveBeenCalled()
  })

  it('cancels older pending thread opens synchronously before awaiting and avoids cancelling again after await', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-sync-cancel')]
    })
    let resolveLoad!: (listed: boolean) => void
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLoad = resolve
        })
    )

    const openPromise = activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-sync-cancel'
      }
    })

    expect(mocks.cancelPendingBotThreadOpen).toHaveBeenCalledTimes(1)

    mocks.groups = [group]
    resolveLoad(true)

    await expect(openPromise).resolves.toBe(true)
    expect(mocks.cancelPendingBotThreadOpen).toHaveBeenCalledTimes(1)
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(group, 'group-1', 'Release Crew')
  })

  it('yields silently without cancelling newer bot-thread links or opening room when revision advances during refresh', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-newer-link')]
    })
    let resolveLoad!: (listed: boolean) => void
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLoad = resolve
        })
    )

    const openPromise = activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-newer-link'
      }
    })
    expect(mocks.cancelPendingBotThreadOpen).toHaveBeenCalledTimes(1)
    mocks.cancelPendingBotThreadOpen.mockClear()

    // Simulate a newer external bot-thread link starting while the group list was loading.
    mocks.revision += 1
    mocks.groups = [group]
    resolveLoad(true)

    await expect(openPromise).resolves.toBe(false)
    expect(mocks.cancelPendingBotThreadOpen).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('yields without reporting unavailable when revision advances during a miss refresh', async () => {
    let resolveRefresh!: () => void
    mocks.hasListedLocal = true
    mocks.refreshBotHostGroups.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve
        })
    )

    const openPromise = activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-newer-link-miss'
      }
    })
    mocks.cancelPendingBotThreadOpen.mockClear()

    mocks.revision += 1
    resolveRefresh()

    await expect(openPromise).resolves.toBe(false)
    expect(mocks.cancelPendingBotThreadOpen).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
  })

  it('forwards options.deps.signal to openBotGroupRoom and returns false when aborted during room open', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-open-abort')]
    })
    mocks.groups = [group]
    const controller = new AbortController()
    mocks.openBotGroupRoom.mockImplementationOnce(async () => {
      controller.abort()
    })

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: {
          workspaceId: 'folder:bot-home',
          sessionId: 'bot-group-member-open-abort'
        }
      },
      {
        deps: makeDeps({ signal: controller.signal }),
        retry: async () => false
      }
    )

    expect(opened).toBe(false)
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(group, 'group-1', 'Release Crew', {
      signal: controller.signal
    })
    expect(mocks.cancelPendingBotThreadOpen).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
  })

  it('waits for local group list on cold-start miss, re-reads groups, and opens the room when found', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      threads: [
        {
          id: 'thread-1',
          title: 'Bug 55376',
          createdAt: 2,
          members: [makeMember('bot-group-member-cold')]
        }
      ]
    })
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockImplementationOnce(async () => {
      mocks.hasListedLocal = true
      mocks.groups = [group]
      return true
    })

    const opened = await activateAiVaultStructuredSession({
      structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-cold' }
    })

    expect(opened).toBe(true)
    expect(mocks.whenLocalBotGroupsListed).toHaveBeenCalledTimes(1)
    expect(mocks.refreshBotHostGroups).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(group, 'thread-1', 'Bug 55376')
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('refreshes local groups when the local snapshot is already listed but misses a newly created thread', async () => {
    const mobileThreadGroup = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      threads: [
        {
          id: 'thread-mobile',
          title: 'Mobile Thread',
          createdAt: 3,
          members: [makeMember('bot-group-member-mobile')]
        }
      ]
    })
    mocks.hasListedLocal = true
    mocks.groups = [makeGroup({ id: 'group-1', name: 'Release Crew', hostId: 'local' })]
    mocks.refreshBotHostGroups.mockImplementationOnce(async () => {
      mocks.groups = [mobileThreadGroup]
    })

    const opened = await activateAiVaultStructuredSession({
      structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-mobile' }
    })

    expect(opened).toBe(true)
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).toHaveBeenCalledWith('local')
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(
      mobileThreadGroup,
      'thread-mobile',
      'Mobile Thread'
    )
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('refreshes the paired remote host groups when a remote host target misses', async () => {
    const remoteGroup = makeGroup({
      id: 'group-remote',
      name: 'Studio Crew',
      members: [makeMember('bot-group-member-studio')]
    })
    mocks.hasListedLocal = false
    mocks.refreshBotHostGroups.mockImplementationOnce(async () => {
      mocks.groups = [remoteGroup]
    })

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: {
          workspaceId: 'folder:studio-home',
          sessionId: 'bot-group-member-studio'
        }
      },
      undefined,
      { kind: 'environment', environmentId: 'studio' }
    )

    expect(opened).toBe(true)
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).toHaveBeenCalledWith('runtime:studio')
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(remoteGroup, 'group-remote', 'Studio Crew')
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('reports unavailable and never opens standalone chat when the room is still missing after cold-start loading', async () => {
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockResolvedValueOnce(true)

    const opened = await activateAiVaultStructuredSession({
      agent: 'claude',
      structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-missing' }
    })

    expect(opened).toBe(false)
    expect(mocks.showChatOpenUnavailable).toHaveBeenCalledWith(
      { detail: 'Group room not found.', retry: expect.any(Function) },
      'claude'
    )
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('reports Group room not found after stale local refresh resolves with no matching room', async () => {
    mocks.hasListedLocal = true
    mocks.refreshBotHostGroups.mockResolvedValueOnce(undefined)

    const opened = await activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-stale-miss'
      }
    })

    expect(opened).toBe(false)
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).toHaveBeenCalledWith('local')
    expect(mocks.showChatOpenUnavailable).toHaveBeenCalledWith(
      { detail: 'Group room not found.', retry: expect.any(Function) },
      ''
    )
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('reports Group room not found after paired remote refresh resolves with no matching room', async () => {
    mocks.hasListedLocal = false
    mocks.refreshBotHostGroups.mockResolvedValueOnce(undefined)

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: {
          workspaceId: 'folder:studio-home',
          sessionId: 'bot-group-member-remote-miss'
        }
      },
      undefined,
      { kind: 'environment', environmentId: 'studio' }
    )

    expect(opened).toBe(false)
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).toHaveBeenCalledTimes(1)
    expect(mocks.refreshBotHostGroups).toHaveBeenCalledWith('runtime:studio')
    expect(mocks.showChatOpenUnavailable).toHaveBeenCalledWith(
      { detail: 'Group room not found.', retry: expect.any(Function) },
      ''
    )
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('uses custom options.deps.unavailable instead of global feedback when room is missing', async () => {
    const unavailable = vi.fn()
    mocks.hasListedLocal = true

    const opened = await activateAiVaultStructuredSession(
      {
        agent: 'codex',
        structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-deps' }
      },
      {
        deps: makeDeps({ unavailable }),
        retry: async () => false
      }
    )

    expect(opened).toBe(false)
    expect(unavailable).toHaveBeenCalledWith('codex', {
      detail: 'Group room not found.',
      retry: expect.any(Function)
    })
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
  })

  it('reports Group list not loaded with a working retry when whenLocalBotGroupsListed returns false', async () => {
    const recoveredGroup = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-retry-local')]
    })
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockResolvedValueOnce(false)

    const opened = await activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-retry-local'
      }
    })

    expect(opened).toBe(false)
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).toHaveBeenCalledWith(
      { detail: 'Group list not loaded.', retry: expect.any(Function) },
      ''
    )

    mocks.whenLocalBotGroupsListed.mockImplementationOnce(async () => {
      mocks.hasListedLocal = true
      mocks.groups = [recoveredGroup]
      return true
    })
    const retry = mocks.showChatOpenUnavailable.mock.calls[0][0].retry
    await retry()

    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(recoveredGroup, 'group-1', 'Release Crew')
  })

  it('reports Group list not loaded with a working retry when refreshBotHostGroups rejects', async () => {
    const recoveredGroup = makeGroup({
      id: 'group-remote',
      name: 'Studio Crew',
      members: [makeMember('bot-group-member-retry-remote')]
    })
    mocks.refreshBotHostGroups.mockRejectedValueOnce(new Error('offline'))

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: {
          workspaceId: 'folder:studio-home',
          sessionId: 'bot-group-member-retry-remote'
        }
      },
      undefined,
      { kind: 'environment', environmentId: 'studio' }
    )

    expect(opened).toBe(false)
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).toHaveBeenCalledWith(
      { detail: 'Group list not loaded.', retry: expect.any(Function) },
      ''
    )

    mocks.refreshBotHostGroups.mockImplementationOnce(async () => {
      mocks.groups = [recoveredGroup]
    })
    const retry = mocks.showChatOpenUnavailable.mock.calls[0][0].retry
    await retry()

    expect(mocks.refreshBotHostGroups).toHaveBeenNthCalledWith(2, 'runtime:studio')
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(
      recoveredGroup,
      'group-remote',
      'Studio Crew'
    )
  })

  it('returns false immediately when signal is already aborted before calling', async () => {
    const controller = new AbortController()
    controller.abort()
    const unavailable = vi.fn()

    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: {
          workspaceId: 'folder:bot-home',
          sessionId: 'bot-group-member-preaborted'
        }
      },
      {
        deps: makeDeps({ signal: controller.signal, unavailable }),
        retry: async () => false
      }
    )

    expect(opened).toBe(false)
    expect(mocks.readBotGroups).not.toHaveBeenCalled()
    expect(mocks.whenLocalBotGroupsListed).not.toHaveBeenCalled()
    expect(mocks.refreshBotHostGroups).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
    expect(unavailable).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('returns false quietly when signal aborts while awaiting the group list', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-abort')]
    })
    const controller = new AbortController()
    const unavailable = vi.fn()
    let resolveLoad!: (listed: boolean) => void
    mocks.hasListedLocal = false
    mocks.whenLocalBotGroupsListed.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLoad = resolve
        })
    )

    const openPromise = activateAiVaultStructuredSession(
      {
        structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-abort' }
      },
      {
        deps: makeDeps({ signal: controller.signal, unavailable }),
        retry: async () => false
      }
    )

    controller.abort()
    mocks.groups = [group]
    resolveLoad(true)

    await expect(openPromise).resolves.toBe(false)
    expect(mocks.cancelPendingBotThreadOpen).not.toHaveBeenCalled()
    expect(mocks.openBotGroupRoom).not.toHaveBeenCalled()
    expect(unavailable).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('preserves custom options.retry when provided, swallows retry rejections, and defaults otherwise', async () => {
    const customRetry = vi.fn().mockRejectedValueOnce(new Error('retry failed'))
    mocks.hasListedLocal = true

    const first = await activateAiVaultStructuredSession(
      {
        structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-custom' }
      },
      { retry: customRetry }
    )
    expect(first).toBe(false)
    await expect(mocks.showChatOpenUnavailable.mock.calls[0][0].retry()).resolves.toBeUndefined()
    expect(customRetry).toHaveBeenCalledTimes(1)
    expect(customRetry).toHaveBeenCalledWith()

    const defaultRetryGroup = makeGroup({
      id: 'group-default',
      name: 'Default Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-default')]
    })
    const second = await activateAiVaultStructuredSession({
      structuredSession: { workspaceId: 'folder:bot-home', sessionId: 'bot-group-member-default' }
    })
    expect(second).toBe(false)

    mocks.refreshBotHostGroups.mockImplementationOnce(async () => {
      mocks.groups = [defaultRetryGroup]
    })
    await mocks.showChatOpenUnavailable.mock.calls[1][0].retry()
    expect(mocks.openBotGroupRoom).toHaveBeenCalledWith(
      defaultRetryGroup,
      'group-default',
      'Default Crew'
    )
  })

  it('toasts once and returns false when openBotGroupRoom throws unnotified BotGroupRoomUnavailableError', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-home-missing')]
    })
    mocks.groups = [group]
    mocks.openBotGroupRoom.mockRejectedValueOnce(
      new BotGroupRoomUnavailableError('Home unavailable', false)
    )

    const opened = await activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-home-missing'
      }
    })

    expect(opened).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith('Home unavailable')
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('returns false quietly when openBotGroupRoom throws already-notified BotGroupRoomUnavailableError', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-home-blocked')]
    })
    mocks.groups = [group]
    mocks.openBotGroupRoom.mockRejectedValueOnce(
      new BotGroupRoomUnavailableError('Blocked path', true)
    )

    const opened = await activateAiVaultStructuredSession({
      structuredSession: {
        workspaceId: 'folder:bot-home',
        sessionId: 'bot-group-member-home-blocked'
      }
    })

    expect(opened).toBe(false)
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSessionInteraction).not.toHaveBeenCalled()
  })

  it('rethrows unexpected non-BotGroupRoomUnavailableError failures from openBotGroupRoom', async () => {
    const group = makeGroup({
      id: 'group-1',
      name: 'Release Crew',
      hostId: 'local',
      members: [makeMember('bot-group-member-unexpected-err')]
    })
    mocks.groups = [group]
    mocks.openBotGroupRoom.mockRejectedValueOnce(new Error('ipc crashed'))

    await expect(
      activateAiVaultStructuredSession({
        structuredSession: {
          workspaceId: 'folder:bot-home',
          sessionId: 'bot-group-member-unexpected-err'
        }
      })
    ).rejects.toThrow('ipc crashed')
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.showChatOpenUnavailable).not.toHaveBeenCalled()
  })
})
