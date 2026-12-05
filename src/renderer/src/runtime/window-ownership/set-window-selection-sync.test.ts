import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { installSetWindowSelectionSync } from './set-window-selection-sync'

const REMOTE_HOST = toRuntimeExecutionHostId('paired-server-r5')
const BOT_ID = 'bot-r5'
const HOME_FOLDER_ID = 'fw-bot-r5'
const HOME_KEY = folderWorkspaceKey(HOME_FOLDER_ID)
const WINDOW_KEY = 'win-bot-r5'

const EMPTY_LIST_ANSWER = {
  threadReplies: false,
  webhooks: false
} as const

function makeRemoteBot(): Bot {
  return stampBotHost(REMOTE_HOST, {
    id: BOT_ID,
    name: 'Server bot',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'server-bot',
    folderWorkspaceId: HOME_FOLDER_ID,
    agent: 'claude',
    avatar: mascotAvatar('D1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-r5',
    createdAt: 1,
    updatedAt: 1
  })
}

describe('installSetWindowSelectionSync (bot window R5 listing guard)', () => {
  const originalWindow = globalThis.window
  const prevSessionReady = useAppStore.getState().workspaceSessionReady
  const prevActiveWorktreeId = useAppStore.getState().activeWorktreeId
  let unsubs: (() => void)[] = []

  beforeEach(() => {
    unsubs = []
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState({ workspaceSessionReady: true, activeWorktreeId: null })
  })

  afterEach(() => {
    for (const stop of unsubs) {
      stop()
    }
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState({
      workspaceSessionReady: prevSessionReady,
      activeWorktreeId: prevActiveWorktreeId
    })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  function installBotWindowEnv() {
    const runtimeCall = vi.fn<(request: { method: string; params?: unknown }) => Promise<unknown>>(
      async (request) => {
        if (request.method === 'window.release') {
          return { ok: true, result: { ok: true } }
        }
        return { ok: true, result: {} }
      }
    )
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          ownership: {
            windowKey: WINDOW_KEY,
            windowKind: 'bot',
            select: vi.fn(async () => ({ ok: true }))
          },
          runtime: {
            call: runtimeCall
          },
          runtimeEnvironments: {
            call: vi.fn(async (request: { method: string }) =>
              request.method === 'status.get'
                ? createCompatibleRuntimeStatusResponse()
                : { ok: true, result: { folderWorkspaces: [] } }
            )
          }
        }
      },
      configurable: true,
      writable: true
    })
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: WINDOW_KEY,
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: REMOTE_HOST,
              homeWorkspaceKey: HOME_KEY,
              botId: BOT_ID
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(REMOTE_HOST, HOME_KEY)]: WINDOW_KEY
      }
    })
    return { runtimeCall }
  }

  it('keeps a paired-server bot window open while the host is live with a pending bot list, then releases once the landed list omits the bot', () => {
    const { runtimeCall } = installBotWindowEnv()
    installSetWindowSelectionSync(unsubs)

    // Host becomes live before its async bots.list answer lands (listed === 'pending', bots === []).
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    const releaseCallsBefore = runtimeCall.mock.calls.filter(
      ([req]) => req.method === 'window.release'
    )
    expect(releaseCallsBefore).toHaveLength(0)

    // Once the host's bot list read lands without the bot, the window releases its stale claim.
    publishBots([], EMPTY_LIST_ANSWER, REMOTE_HOST)
    const releaseCallsAfter = runtimeCall.mock.calls.filter(
      ([req]) => req.method === 'window.release'
    )
    expect(releaseCallsAfter).toHaveLength(1)
    expect(releaseCallsAfter[0]?.[0]).toEqual({
      method: 'window.release',
      params: { windowKey: WINDOW_KEY }
    })
  })

  it('keeps a paired-server bot window open when the landed bot list still contains the bot', () => {
    const { runtimeCall } = installBotWindowEnv()
    installSetWindowSelectionSync(unsubs)

    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([makeRemoteBot()], EMPTY_LIST_ANSWER, REMOTE_HOST)

    const releaseCalls = runtimeCall.mock.calls.filter(([req]) => req.method === 'window.release')
    expect(releaseCalls).toHaveLength(0)
  })

  function releaseCount(runtimeCall: ReturnType<typeof installBotWindowEnv>['runtimeCall']) {
    return runtimeCall.mock.calls.filter(([req]) => req.method === 'window.release').length
  }

  function listRemoteHost(state: 'live' | 'offline'): void {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state }
      ],
      updateNeeded: []
    })
  }

  it('releases once when the paired bot is deleted while its window is open', () => {
    const { runtimeCall } = installBotWindowEnv()
    installSetWindowSelectionSync(unsubs)
    listRemoteHost('live')
    publishBots([makeRemoteBot()], EMPTY_LIST_ANSWER, REMOTE_HOST)
    expect(releaseCount(runtimeCall)).toBe(0)

    publishBots([], EMPTY_LIST_ANSWER, REMOTE_HOST)
    expect(releaseCount(runtimeCall)).toBe(1)

    // Later notices for the same missing bot never release again.
    publishBots([], { ...EMPTY_LIST_ANSWER, threadReplies: true }, REMOTE_HOST)
    expect(releaseCount(runtimeCall)).toBe(1)
  })

  it('keeps the window while the host is offline and through its return, until a read omits the bot', () => {
    const { runtimeCall } = installBotWindowEnv()
    installSetWindowSelectionSync(unsubs)
    listRemoteHost('live')
    publishBots([makeRemoteBot()], EMPTY_LIST_ANSWER, REMOTE_HOST)

    listRemoteHost('offline')
    expect(releaseCount(runtimeCall)).toBe(0)
    // Back online, the last read still lists the bot until the new read lands.
    listRemoteHost('live')
    expect(releaseCount(runtimeCall)).toBe(0)

    publishBots([], EMPTY_LIST_ANSWER, REMOTE_HOST)
    expect(releaseCount(runtimeCall)).toBe(1)
  })
})
