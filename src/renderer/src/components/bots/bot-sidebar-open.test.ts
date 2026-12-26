// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<(host: unknown, method: string, params?: unknown) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params),
  callRuntimeRpcResponse: async (host: unknown, method: string, params?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await mocks.rpc(host, method, params)
  })
}))

import { openBotHomeTab } from '@/lib/bot-home-open'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'

const HOME_ID = 'bot-home-1'
const HOME_KEY = `folder:${HOME_ID}`
const OTHER_HOME_ID = 'bot-home-2'
const OTHER_HOME_KEY = `folder:${OTHER_HOME_ID}`

const BOT: Bot = {
  id: 'bot-1',
  name: 'Alpha',
  hostId: 'local',
  folder: 'alpha',
  folderWorkspaceId: HOME_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-chat'
}

function seedHomeWorkspace(): void {
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({
        id: HOME_ID,
        name: 'Alpha',
        projectGroupId: 'bots',
        folderPath: '/tmp/alpha'
      })
    ],
    fetchFolderWorkspaces: async () => {}
  })
}

beforeEach(() => {
  mocks.rpc.mockReset()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  clearRuntimeCompatibilityCache()
  useAppStore.setState(useAppStore.getInitialState(), true)
  seedHomeWorkspace()
})

afterEach(() => {
  // Cancel any focus request still waiting for a composer before happy-dom removes the document.
  document.dispatchEvent(new Event('pointerdown'))
  endSharedBotPendingOpen()
  clearRuntimeCompatibilityCache()
})

describe('numbered bot Home activation', () => {
  it.each([null, 'home-chat'])(
    'settles a numbered Home request after ownership changes during lookup (%s)',
    async (sessionId) => {
      const bot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<{ sessionId: string }>()
      mocks.rpc.mockImplementation(async (_host, method) => {
        if (method === 'bots.chat.open') {
          return lookup.promise
        }
        return method === 'bots.list' ? { bots: [bot] } : {}
      })
      const previousApi = window.api
      const select = vi.fn().mockResolvedValue(true)
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...previousApi, ownership: { select } }
      })
      try {
        useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
        const home = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
          entityId: 'home-chat',
          label: 'Home',
          activate: false
        })
        const thread = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
          entityId: 'thread',
          label: 'Thread',
          activate: true
        })
        setWindowOwnershipSnapshot(
          {
            claims: [],
            ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
          },
          { hydrated: true }
        )
        const opening = openBotHomeTab(bot, { requireHome: true })
        if (sessionId) {
          setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
          lookup.resolve({ sessionId })
        } else {
          lookup.reject(new Error('Home is unavailable'))
        }
        await expect(opening).resolves.toBe(sessionId !== null)
        expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(
          sessionId ? home.id : thread.id
        )
        expect(select).not.toHaveBeenCalled()
      } finally {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  )

  it.each(['opened', 'failed', 'superseded'])(
    'settles numbered Home from owner activation or cancellation (%s)',
    async (outcome) => {
      const bot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<{ sessionId: string }>()
      mocks.rpc.mockImplementation(async (_host, method) =>
        method === 'bots.chat.open' ? lookup.promise : { bots: [bot] }
      )
      const previousApi = window.api
      const delivered = Promise.withResolvers<BotOpenRequest>()
      const openBot = vi.fn(async (request: BotOpenRequest) => {
        delivered.resolve(request)
        return { ok: true }
      })
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...previousApi, ownership: { openBot } }
      })
      try {
        useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
        setWindowOwnershipSnapshot(
          {
            claims: [],
            ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
          },
          { hydrated: true }
        )
        const opening = openBotHomeTab(bot, { requireHome: true })
        lookup.resolve({ sessionId: 'home-chat' })
        const request = await delivered.promise
        expect(request.reviewId).toBeTruthy()
        const activation = Promise.withResolvers<boolean>()
        const ownerStarted = Promise.withResolvers<undefined>()
        const owner = receiveReviewOpen(request.reviewId!, (signal) => {
          ownerStarted.resolve(undefined)
          return activation.promise.then((opened) => opened && !signal.aborted)
        })
        await ownerStarted.promise
        if (outcome === 'superseded') {
          useAppStore.setState({ activeWorktreeId: OTHER_HOME_KEY })
        } else {
          activation.resolve(outcome === 'opened')
        }
        await expect(opening).resolves.toBe(outcome === 'opened')
        await owner
        if (outcome === 'superseded') {
          expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_HOME_KEY)
        }
      } finally {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  )

  it('cancels a routed numbered Home when the sender picks another tab', async () => {
    const previousApi = window.api
    const delivered = Promise.withResolvers<BotOpenRequest>()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...previousApi,
        ownership: {
          openBot: async (request: BotOpenRequest) => {
            delivered.resolve(request)
            return { ok: true }
          }
        }
      }
    })
    try {
      useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
      useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
        entityId: 'thread-1',
        label: 'Thread 1',
        activate: true
      })
      const newerTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
        entityId: 'thread-2',
        label: 'Thread 2',
        activate: false
      })
      setWindowOwnershipSnapshot(
        {
          claims: [],
          ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
        },
        { hydrated: true }
      )
      const opening = openBotHomeTab(BOT, { requireHome: true })
      const request = await delivered.promise
      const activation = Promise.withResolvers<boolean>()
      const ownerStarted = Promise.withResolvers<void>()
      const owner = receiveReviewOpen(request.reviewId!, (signal) => {
        ownerStarted.resolve()
        return activation.promise.then((opened) => opened && !signal.aborted)
      })
      await ownerStarted.promise
      useAppStore.getState().activateTab(newerTab.id, { worktreeId: HOME_KEY })
      activation.resolve(true)
      await expect(opening).resolves.toBe(false)
      await owner
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(newerTab.id)
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

  it.each(['home', 'side', 'uncached', 'superseded'] as const)(
    'only completes numbered Home on a confirmed cached tab when lookup fails (%s)',
    async (surface) => {
      const staleBot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<never>()
      mocks.rpc.mockImplementation(async (_host, method) =>
        method === 'bots.chat.open' ? lookup.promise : {}
      )
      publishBots([BOT])
      try {
        if (surface === 'uncached') {
          useAppStore.setState({ folderWorkspaces: [] })
        } else {
          useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
            entityId: 'home-chat',
            label: 'Home',
            activate: surface !== 'side'
          })
          if (surface === 'side') {
            useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
              entityId: 'side-chat',
              label: 'Home',
              activate: true
            })
          }
        }
        const opening = openBotHomeTab(staleBot, { requireHome: true })
        if (surface === 'superseded') {
          useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
            entityId: 'newer-chat',
            label: 'Newer chat',
            activate: true
          })
        }
        lookup.reject(new Error('Home lookup unavailable'))
        await expect(opening).resolves.toBe(surface === 'home')
        if (surface === 'superseded') {
          expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe('newer-chat')
        }
      } finally {
        publishBots([])
      }
    }
  )
})
