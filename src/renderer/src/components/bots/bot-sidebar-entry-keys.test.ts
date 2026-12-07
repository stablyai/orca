import { describe, expect, it } from 'vitest'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  withoutPoppedOutBots
} from '../../../../shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { buildWindowOwnershipLookup } from '../../../../shared/window-ownership/window-ownership-lookup'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'

const REMOTE_HOST: ExecutionHostId = 'runtime:g16'

type TestEntry = BotSidebarEntry<
  { id: string; hostId: ExecutionHostId },
  { id: string; hostId: ExecutionHostId },
  { id: string }
>

function makeBotEntry(id: string, homeId: string, hostId: ExecutionHostId): TestEntry {
  const bot = { id, hostId }
  return { kind: 'bot', id: botSidebarEntryKey(bot), bot, home: { id: homeId } }
}

function makeGroupEntry(id: string, homeId: string, hostId: ExecutionHostId): TestEntry {
  const group = { id, hostId }
  return { kind: 'group', id: botSidebarEntryKey(group), group, home: { id: homeId } }
}

describe('poppedOutBotEntryKeys', () => {
  it('identifies popped-out single bots and popped-out bot groups (local and remote) while keeping main-owned ones', () => {
    const mainBot = makeBotEntry('bot-main', 'fw-bot-main', LOCAL_EXECUTION_HOST_ID)
    const poppedBot = makeBotEntry('bot-popped', 'fw-bot-popped', LOCAL_EXECUTION_HOST_ID)
    const mainGroup = makeGroupEntry('grp-main', 'fw-grp-main', LOCAL_EXECUTION_HOST_ID)
    const poppedGroup = makeGroupEntry('grp-popped', 'fw-grp-popped', LOCAL_EXECUTION_HOST_ID)
    const poppedRemoteGroup = makeGroupEntry('grp-remote', 'fw-grp-remote', REMOTE_HOST)
    const entries = [mainBot, poppedBot, mainGroup, poppedGroup, poppedRemoteGroup]

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-bot',
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              botId: 'bot-popped',
              homeWorkspaceKey: folderWorkspaceKey('fw-bot-popped')
            }
          ]
        },
        {
          windowKey: 'win-grp-local',
          windowNumber: 3,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              botId: 'grp-popped',
              homeWorkspaceKey: folderWorkspaceKey('fw-grp-popped')
            }
          ]
        },
        {
          windowKey: 'win-grp-remote',
          windowNumber: 4,
          claims: [
            {
              kind: 'bot',
              hostId: REMOTE_HOST,
              botId: 'grp-remote',
              homeWorkspaceKey: folderWorkspaceKey('fw-grp-remote')
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey('fw-bot-popped'))]:
          'win-bot',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey('fw-grp-popped'))]:
          'win-grp-local',
        [workspaceIdentityOf(REMOTE_HOST, folderWorkspaceKey('fw-grp-remote'))]: 'win-grp-remote'
      }
    }

    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      value: { api: { ownership: { windowKey: MAIN_WINDOW_KEY, windowKind: 'main' } } },
      configurable: true,
      writable: true
    })
    try {
      const lookup = buildWindowOwnershipLookup(snapshot)
      const poppedKeys = poppedOutBotEntryKeys(entries, lookup)

      expect(poppedKeys).toEqual(new Set([poppedBot.id, poppedGroup.id, poppedRemoteGroup.id]))

      const hiding = { ...DEFAULT_BOT_SIDEBAR_VIEW, hidePoppedOutBots: true }
      const visible = withoutPoppedOutBots(entries, hiding, (entry) => poppedKeys.has(entry.id))
      expect(visible.map((entry) => entry.id)).toEqual([mainBot.id, mainGroup.id])

      // Inside the popped-out group's own window, that group is not foreign-owned.
      Object.defineProperty(globalThis, 'window', {
        value: { api: { ownership: { windowKey: 'win-grp-local', windowKind: 'bot' } } },
        configurable: true,
        writable: true
      })
      expect(poppedOutBotEntryKeys(entries, lookup).has(poppedGroup.id)).toBe(false)
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true
      })
    }
  })
})
