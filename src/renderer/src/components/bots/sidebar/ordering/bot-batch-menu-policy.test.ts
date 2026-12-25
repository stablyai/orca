import { describe, expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { BotGroup } from '../../../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from '../../../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveBotBatchMenuPlan } from './bot-batch-menu-policy'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const makeHome = (id: string) =>
  makeFolderWorkspace({ id, projectGroupId: 'bots-root', name: id, folderPath: `/bots/${id}` })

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

function makeBotWindow(windowKey: string, botIds: readonly string[]): WindowClaims {
  return {
    windowKey,
    claims: botIds.map((botId) => ({
      kind: 'bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: folderWorkspaceKey(`home-${botId}`),
      botId
    }))
  }
}

describe('resolveBotBatchMenuPlan', () => {
  it('names each held bot once however many bots are selected', () => {
    const described: string[] = []
    const plan = resolveBotBatchMenuPlan({
      entries: ['a', 'b', 'c', 'd', 'e'].map(makeBotEntry),
      snapshot: {
        claims: [makeBotWindow('win-1', ['held-1', 'held-2']), makeBotWindow('win-2', ['held-3'])],
        ownerByWorkspace: {}
      },
      thisWindowKey: 'main',
      notificationsMutedByWorktree: {},
      isHostOffline: () => false,
      isSharedHost: () => false,
      describeClaim: (claim) => {
        const label = claim.kind === 'bot' ? claim.botId : ''
        described.push(label)
        return label
      }
    })

    expect(plan.moveDestinations.map((d) => d.label)).toEqual(['held-1, held-2', 'held-3'])
    expect(described).toEqual(['held-1', 'held-2', 'held-3'])
  })

  it('lists every window for a selection spread over this window, another window and a group', () => {
    const names: Record<string, string> = {
      here: 'Here',
      there: 'There (studio-mac)',
      'big-1': 'One',
      'big-2': 'Two',
      'big-3': 'Three'
    }
    const plan = resolveBotBatchMenuPlan({
      entries: [makeBotEntry('here'), makeBotEntry('there'), makeGroupEntry('group')],
      snapshot: {
        claims: [
          makeBotWindow('win-here', ['here']),
          makeBotWindow('win-there', ['there']),
          makeBotWindow('win-big', ['big-1', 'big-2', 'big-3', 'big-4', 'big-5']),
          makeBotWindow('win-unnamed', ['unknown'])
        ],
        ownerByWorkspace: {}
      },
      thisWindowKey: 'win-here',
      notificationsMutedByWorktree: {},
      isHostOffline: () => false,
      isSharedHost: () => false,
      describeClaim: (claim) => (claim.kind === 'bot' ? (names[claim.botId] ?? null) : null),
      formatOverflow: (count) => `plus ${count}`,
      fallbackWindowLabel: (windowKey) => `Window ${windowKey}`
    })

    expect(plan.moveDestinations).toEqual([
      { kind: 'bot', windowKey: 'win-there', label: 'There (studio-mac)', action: 'claim' },
      {
        kind: 'bot',
        windowKey: 'win-big',
        label: 'One, Two, Three plus 2',
        namesLabel: 'One, Two, Three',
        overflowLabel: 'plus 2',
        action: 'claim'
      },
      { kind: 'bot', windowKey: 'win-unnamed', label: 'Window win-unnamed', action: 'claim' },
      { kind: 'bot', windowKey: 'win-here', label: 'Here', action: 'claim' }
    ])
  })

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
      },
      {
        kind: 'workspace',
        windowKey: 'win-ws',
        label: 'Alpha · main',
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
