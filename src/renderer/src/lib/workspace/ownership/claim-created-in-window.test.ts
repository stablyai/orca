import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { scopeBotWindowItems } from '@/components/bots/bot-window-scope'
import {
  buildProjectWindowComposerModalData,
  buildWorkspaceWindowComposerModalData
} from '@/lib/workspace/creation/project-window-create-target'
import {
  claimCreatedBotGroupInCurrentWindow,
  claimCreatedBotInCurrentWindow,
  claimCreatedWorkspaceInCurrentWindow
} from './claim-created-in-window'
import { setWindowOwnershipSnapshot } from './window-ownership-client'

function setWindowIdentity(windowKey: string, windowKind: string, callMock = vi.fn()) {
  const prev: unknown = Reflect.get(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      api: {
        ownership: {
          windowKey,
          windowKind,
          get: vi.fn(async () => null)
        },
        runtime: {
          call: callMock
        }
      }
    }
  })
  return () => {
    if (prev === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: prev
      })
    }
  }
}

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar('O1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: 0,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeGroup(id: string, name: string): BotGroup {
  return {
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    revision: 1,
    replyMode: { kind: 'mentions' },
    members: [],
    createdAt: 1
  }
}

describe('popped-out window creation routing and scoping', () => {
  let restoreWindow: (() => void) | undefined

  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    restoreWindow?.()
    restoreWindow = undefined
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  it('claims a bot and bot group created inside a bot window into that window, and does nothing in main', async () => {
    const bot = makeBot('bot-new', 'Release Bot')
    const group = makeGroup('group-new', 'Release Squad')
    const callMock = vi.fn(async () => ({ ok: true, result: { ok: true, windowKey: 'win-bot-1' } }))

    // Main window: creation helper is a no-op so main/agent placement rules remain untouched.
    restoreWindow = setWindowIdentity(MAIN_WINDOW_KEY, 'main', callMock)
    expect(await claimCreatedBotInCurrentWindow(bot)).toBe(false)
    expect(await claimCreatedBotGroupInCurrentWindow(group)).toBe(false)
    expect(callMock).not.toHaveBeenCalled()
    restoreWindow()

    // Bot window: claims both the new bot and the new group into this bot window.
    restoreWindow = setWindowIdentity('win-bot-1', 'bot', callMock)
    expect(await claimCreatedBotInCurrentWindow(bot)).toBe(true)
    expect(await claimCreatedBotGroupInCurrentWindow(group)).toBe(true)
    expect(callMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: 'window.claim',
        params: expect.objectContaining({
          item: {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: folderWorkspaceKey('fw-bot-new'),
            botId: 'bot-new'
          },
          target: { windowKey: 'win-bot-1' },
          select: true
        })
      })
    )
    expect(callMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'window.claim',
        params: expect.objectContaining({
          item: {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: folderWorkspaceKey('fw-group-new'),
            botId: 'group-new'
          },
          target: { windowKey: 'win-bot-1' },
          select: true
        })
      })
    )
  })

  it('claims a workspace created inside a workspace window into that window, and does nothing in main or project windows', async () => {
    const callMock = vi.fn(async () => ({ ok: true, result: { ok: true, windowKey: 'win-ws-1' } }))

    restoreWindow = setWindowIdentity(MAIN_WINDOW_KEY, 'main', callMock)
    expect(
      await claimCreatedWorkspaceInCurrentWindow({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'repo-a::/ws-2'
      })
    ).toBe(false)
    restoreWindow()

    restoreWindow = setWindowIdentity('win-proj-1', 'project', callMock)
    expect(
      await claimCreatedWorkspaceInCurrentWindow({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'repo-a::/ws-2'
      })
    ).toBe(false)
    restoreWindow()

    restoreWindow = setWindowIdentity('win-ws-1', 'workspace', callMock)
    expect(
      await claimCreatedWorkspaceInCurrentWindow({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'repo-a::/ws-2',
        instanceId: 'inst-2'
      })
    ).toBe(true)
    expect(callMock).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'window.claim',
        params: expect.objectContaining({
          item: {
            kind: 'workspace',
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: 'repo-a::/ws-2',
            instanceId: 'inst-2'
          },
          target: { windowKey: 'win-ws-1' },
          select: true
        })
      })
    )
  })

  it('fixes the project in project windows and defaults (changeable) to the active workspace project in workspace windows', () => {
    const repoA: Repo = {
      id: 'repo-a',
      path: '/repos/orca',
      displayName: 'orca',
      badgeColor: '#f97316',
      addedAt: 0
    }
    const repoB: Repo = {
      id: 'repo-b',
      path: '/repos/docs-site',
      displayName: 'docs-site',
      badgeColor: '#737373',
      addedAt: 0
    }

    // Project window: locked to claimed repo.
    restoreWindow = setWindowIdentity('win-proj', 'project')
    const projSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-proj',
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
        }
      ],
      ownerByWorkspace: {}
    }
    setWindowOwnershipSnapshot(projSnapshot)
    const projData = buildProjectWindowComposerModalData(
      { repos: [repoA, repoB], projectHostSetups: [] },
      'sidebar'
    )
    expect(projData).toMatchObject({
      initialRepoId: 'repo-a',
      lockProject: true,
      telemetrySource: 'sidebar'
    })
    restoreWindow()

    // Workspace window: defaults to active workspace's project without locking.
    restoreWindow = setWindowIdentity('win-ws', 'workspace')
    const wsSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-ws',
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::/ws-1' },
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-b::/ws-2' }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/ws-1')]: 'win-ws',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-b::/ws-2')]: 'win-ws'
      }
    }
    setWindowOwnershipSnapshot(wsSnapshot)
    const wsData = buildWorkspaceWindowComposerModalData(
      {
        repos: [repoA, repoB],
        projectHostSetups: [],
        activeWorktreeId: 'repo-b::/ws-2',
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
      },
      'sidebar'
    )
    expect(wsData).toMatchObject({
      initialRepoId: 'repo-b',
      telemetrySource: 'sidebar'
    })
    expect(wsData?.lockProject).toBeUndefined()
  })

  it('scopes bot window entries strictly to the bots and groups claimed by that window', () => {
    const bot1 = makeBot('bot-1', 'Release Helper')
    const bot2 = makeBot('bot-2', 'Docs Bot')
    const botOther = makeBot('bot-3', 'Main Only Bot')
    const groupInWin = makeGroup('group-1', 'Release Squad')
    const groupOther = makeGroup('group-2', 'Main Squad')

    const scoped = scopeBotWindowItems(
      [
        {
          kind: 'bot',
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: folderWorkspaceKey('fw-bot-1'),
          botId: 'bot-1'
        },
        {
          kind: 'bot',
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: folderWorkspaceKey('fw-bot-2'),
          botId: 'bot-2'
        },
        {
          kind: 'bot',
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: folderWorkspaceKey('fw-group-1'),
          botId: 'group-1'
        }
      ],
      [bot1, bot2, botOther],
      [groupInWin, groupOther]
    )

    expect(scoped.bots.map((b) => b.id)).toEqual(['bot-1', 'bot-2'])
    expect(scoped.groups.map((g) => g.id)).toEqual(['group-1'])
  })
})
