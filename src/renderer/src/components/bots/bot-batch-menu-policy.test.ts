import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { resolveBotBatchMenuPlan } from './bot-batch-menu-policy'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

function makeHome(id: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'bots-root',
    name: id,
    folderPath: `/bots/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function makeBotEntry(id: string): BotSidebarSelectionEntry {
  const home = makeHome(`home-${id}`)
  const bot = makeTestBot({
    id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: id,
    folderWorkspaceId: home.id,
    paused: false
  })
  return { kind: 'bot', id: `local/${id}`, bot, home }
}

function makeGroupEntry(id: string): BotSidebarSelectionEntry {
  const home = makeHome(`home-${id}`)
  const group: BotGroup = {
    id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: id,
    revision: 1,
    folder: id,
    folderWorkspaceId: home.id,
    createdAt: 1,
    members: [],
    replyMode: { kind: 'all' }
  }
  return { kind: 'group', id: `local/${id}`, group, home }
}

describe('resolveBotBatchMenuPlan', () => {
  it('includes group chats in mixed selections and computes shared Move to Window destinations', () => {
    const botA = makeBotEntry('bot-a')
    const groupRoom = makeGroupEntry('group-studio')
    const botTargetHome = folderWorkspaceKey('home-target')
    const wsTargetKey = 'repo-1::/repos/app/main'
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-bot',
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: botTargetHome,
              botId: 'bot-target'
            }
          ]
        },
        {
          windowKey: 'win-ws',
          claims: [
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: wsTargetKey
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botTargetHome)]: 'win-bot',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsTargetKey)]: 'win-ws'
      }
    }

    const plan = resolveBotBatchMenuPlan({
      entries: [botA, groupRoom],
      snapshot,
      thisWindowKey: 'main',
      notificationsMutedByWorktree: {},
      isHostOffline: () => false,
      isSharedHost: () => false,
      describeClaim: (claim) => (claim.kind === 'bot' ? 'Lark' : 'Alpha · main')
    })

    expect(plan.eligibleBotClaims).toEqual([
      {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: folderWorkspaceKey('home-bot-a'),
        botId: 'bot-a'
      },
      {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: folderWorkspaceKey('home-group-studio'),
        botId: 'group-studio'
      }
    ])
    expect(plan.eligibleGroupCount).toBe(1)
    expect(plan.moveDestinations).toEqual([
      {
        kind: 'bot',
        windowKey: 'win-bot',
        label: 'Lark',
        action: 'claim'
      }
    ])
  })

  it('tracks popped-out group chats for Move Back and Show Window in mixed selections', () => {
    const botA = makeBotEntry('bot-a')
    const groupRoom = makeGroupEntry('group-studio')
    const botHome = folderWorkspaceKey('home-bot-a')
    const groupHome = folderWorkspaceKey('home-group-studio')
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-pair',
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: botHome,
              botId: 'bot-a'
            },
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: groupHome,
              botId: 'group-studio'
            }
          ]
        },
        {
          windowKey: 'win-other',
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: folderWorkspaceKey('home-other'),
              botId: 'bot-other'
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHome)]: 'win-pair',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, groupHome)]: 'win-pair',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey('home-other'))]:
          'win-other'
      }
    }

    const plan = resolveBotBatchMenuPlan({
      entries: [botA, groupRoom],
      snapshot,
      thisWindowKey: 'main',
      notificationsMutedByWorktree: {},
      isHostOffline: () => false,
      isSharedHost: () => false,
      describeClaim: (claim) => (claim.kind === 'bot' ? claim.botId : null)
    })

    expect(plan.soleTargetWindowKey).toBe('win-pair')
    expect(plan.allEligiblePopped).toBe(true)
    expect(plan.poppedDirectClaims).toHaveLength(2)
    expect(plan.moveDestinations.map((d) => d.windowKey)).toEqual(['win-other'])
  })
})
