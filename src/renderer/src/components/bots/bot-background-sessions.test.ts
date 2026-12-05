// K4: a tabless bot session gets a stand-in in exactly one window, the owner of its target home.
import { describe, expect, it } from 'vitest'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botBackgroundSessionTabs, botSessionStandIn } from './bot-background-sessions'

const BOT_A_FOLDER = 'bot-a-home'
const BOT_B_FOLDER = 'bot-b-home'
const GROUP_FOLDER = 'group-home'
const BOT_A_HOME = folderWorkspaceKey(BOT_A_FOLDER)
const BOT_B_HOME = folderWorkspaceKey(BOT_B_FOLDER)
const GROUP_HOME = folderWorkspaceKey(GROUP_FOLDER)
const BOT_WINDOW = 'bot-2'
const TAB_WINDOW = 'tab-3'

function makeBot(id: string, folderWorkspaceId: string): Bot {
  return {
    id,
    name: id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: folderWorkspaceId,
    folderWorkspaceId,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    chatSessionId: `${id}-home-chat`
  }
}

function makeSummary(sessionId: string, workspaceId: string): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId,
    agent: 'codex',
    status: 'working',
    latestPrompt: '',
    updatedAt: 10
  }
}

const botA = makeBot('bot-a', BOT_A_FOLDER)
const botB = makeBot('bot-b', BOT_B_FOLDER)
const memberSessionId = 'bot-group-member-group-1-bot-a'

const group: BotGroup = {
  id: 'group-1',
  name: 'Crew',
  hostId: LOCAL_EXECUTION_HOST_ID,
  revision: 1,
  folder: GROUP_FOLDER,
  folderWorkspaceId: GROUP_FOLDER,
  replyMode: { kind: 'mentions' },
  members: [{ botId: botA.id, sessionId: memberSessionId }],
  createdAt: 1
}

function botAInWindow2Snapshot(
  splitByWorkspace?: WindowOwnershipSnapshot['splitByWorkspace']
): WindowOwnershipSnapshot {
  return {
    claims: [
      {
        windowKey: BOT_WINDOW,
        windowNumber: 2,
        claims: [
          {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: BOT_A_HOME,
            botId: botA.id
          }
        ]
      }
    ],
    ownerByWorkspace: {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, BOT_A_HOME)]: BOT_WINDOW
    },
    ...(splitByWorkspace ? { splitByWorkspace } : {})
  }
}

describe('botSessionStandIn single-owner fence (K4)', () => {
  it('returns no stand-ins when another window owns the bot home, and unchanged stand-ins in the owner', () => {
    const sessions = new Map<string, AgentSessionStatusSummary>([
      ['home-chat', makeSummary('home-chat', BOT_A_HOME)],
      ['side-chat', makeSummary('side-chat', BOT_A_HOME)],
      ['side-thread', makeSummary('side-thread', BOT_A_HOME)],
      ['bot-b-thread', makeSummary('bot-b-thread', BOT_B_HOME)]
    ])
    const snapshot = botAInWindow2Snapshot()

    // Main does not own bot A, so every session of bot A returns null even with no tabs in main.
    const standInInMain = botSessionStandIn(
      [botA, botB],
      [],
      {},
      {
        snapshot,
        windowKey: MAIN_WINDOW_KEY
      }
    )
    expect(standInInMain(sessions.get('home-chat')!)).toBeNull()
    expect(standInInMain(sessions.get('side-chat')!)).toBeNull()
    expect(standInInMain(sessions.get('side-thread')!)).toBeNull()
    expect(standInInMain(sessions.get('bot-b-thread')!)).toBe(BOT_B_HOME)

    const mainTabs = botBackgroundSessionTabs(
      [botA, botB],
      [],
      sessions,
      {},
      {
        snapshot,
        windowKey: MAIN_WINDOW_KEY
      }
    )
    expect(mainTabs.map((tab) => [tab.entityId, tab.worktreeId])).toEqual([
      ['bot-b-thread', BOT_B_HOME]
    ])

    // Window 2 owns bot A (and draws home-chat as a real tab) and does not own bot B.
    const botWindowTabs = {
      [BOT_A_HOME]: [
        makeStructuredChatTab({
          id: structuredAgentSessionTabId('home-chat'),
          worktreeId: BOT_A_HOME,
          entityId: 'home-chat',
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })
      ]
    }
    const window2StandIns = botBackgroundSessionTabs([botA, botB], [], sessions, botWindowTabs, {
      snapshot,
      windowKey: BOT_WINDOW
    })
    expect(window2StandIns.map((tab) => [tab.entityId, tab.worktreeId])).toEqual([
      ['side-chat', BOT_A_HOME],
      ['side-thread', BOT_A_HOME]
    ])
  })

  it('skips a side chat popped out into a tab window (including reopened agent-chat-tab-v1-* ids)', () => {
    const sessions = new Map<string, AgentSessionStatusSummary>([
      ['side-reopened', makeSummary('side-reopened', BOT_A_HOME)],
      ['side-canonical', makeSummary('side-canonical', BOT_A_HOME)],
      ['side-host-id', makeSummary('side-host-id', BOT_A_HOME)],
      ['side-other-ws', makeSummary('side-other-ws', BOT_A_HOME)],
      ['tabless-thread', makeSummary('tabless-thread', BOT_A_HOME)]
    ])
    const snapshot = botAInWindow2Snapshot({
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, BOT_A_HOME)]: [
        {
          windowKey: TAB_WINDOW,
          tabIds: ['agent-chat-tab-v1-1234'],
          agentSessionIds: ['side-reopened']
        },
        {
          windowKey: 'tab-4',
          tabIds: [
            structuredAgentSessionTabId('side-canonical'),
            structuredAgentSessionHostTabId('side-host-id')
          ]
        }
      ],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, BOT_B_HOME)]: [
        {
          windowKey: 'tab-5',
          tabIds: ['agent-chat-tab-v1-9999'],
          agentSessionIds: ['side-other-ws']
        }
      ]
    })

    const standIn = botSessionStandIn(
      [botA],
      [],
      {},
      {
        snapshot,
        windowKey: BOT_WINDOW
      }
    )
    expect(standIn(sessions.get('side-reopened')!)).toBeNull()
    expect(standIn(sessions.get('side-other-ws')!)).toBeNull()
    expect(standIn(sessions.get('tabless-thread')!)).toBe(BOT_A_HOME)

    const ownerStandIns = botBackgroundSessionTabs(
      [botA],
      [],
      sessions,
      {},
      {
        snapshot,
        windowKey: BOT_WINDOW
      }
    )
    expect(ownerStandIns.map((tab) => tab.entityId)).toEqual(['tabless-thread'])

    // The tab window does not own the home either, so it builds zero stand-ins.
    const tabWindowStandIns = botBackgroundSessionTabs(
      [botA],
      [],
      sessions,
      {},
      {
        snapshot,
        windowKey: TAB_WINDOW
      }
    )
    expect(tabWindowStandIns).toEqual([])
  })

  it('stands in a group member session only in the group home owner when the member bot is popped out', () => {
    const sessions = new Map<string, AgentSessionStatusSummary>([
      [memberSessionId, makeSummary(memberSessionId, BOT_A_HOME)],
      ['bot-a-thread', makeSummary('bot-a-thread', BOT_A_HOME)]
    ])
    const snapshot = botAInWindow2Snapshot()

    // Main owns the group's home (not bot A's), so main keeps only the group member stand-in.
    const mainStandIns = botBackgroundSessionTabs(
      [botA],
      [group],
      sessions,
      {},
      {
        snapshot,
        windowKey: MAIN_WINDOW_KEY
      }
    )
    expect(mainStandIns.map((tab) => [tab.entityId, tab.worktreeId])).toEqual([
      [memberSessionId, GROUP_HOME]
    ])

    // Window 2 owns bot A's home (not the group's), so it gets only bot A's own thread stand-in.
    const botWindowStandIns = botBackgroundSessionTabs(
      [botA],
      [group],
      sessions,
      {},
      {
        snapshot,
        windowKey: BOT_WINDOW
      }
    )
    expect(botWindowStandIns.map((tab) => [tab.entityId, tab.worktreeId])).toEqual([
      ['bot-a-thread', BOT_A_HOME]
    ])
  })
})
