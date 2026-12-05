// B7 / K6: the Home placer only considers groups this window shows and never targets a tab window's group.
import { describe, expect, it } from 'vitest'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botHomeTabMove, claimedElsewhereGroupIds } from './bot-home-tab-placement'

const FOLDER_ID = 'bot-home-folder'
const HOME = folderWorkspaceKey(FOLDER_ID)
const BOT_WINDOW = 'bot-2'
const TAB_WINDOW = 'tab-3'
const BOT: Pick<Bot, 'chatSessionId' | 'hostId' | 'folderWorkspaceId'> = {
  chatSessionId: 'home-session',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: FOLDER_ID
}

function makeGroup(id: string, tabOrder: string[]): TabGroup {
  return {
    id,
    worktreeId: HOME,
    tabOrder,
    activeTabId: tabOrder[0] ?? null
  }
}

describe('botHomeTabMove visible-group fence (B7)', () => {
  it('excludes groups claimed by a tab window so Home is never pulled into that group', () => {
    const poppedSideTab: Tab = makeStructuredChatTab({
      id: 'tab-side',
      groupId: 'group-popped',
      worktreeId: HOME,
      entityId: 'side-session',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const homeTab: Tab = makeStructuredChatTab({
      id: 'tab-home',
      groupId: 'group-visible',
      worktreeId: HOME,
      entityId: 'home-session',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const otherTab: Tab = makeStructuredChatTab({
      id: 'tab-other',
      groupId: 'group-visible',
      worktreeId: HOME,
      entityId: 'other-session',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    // Layout lists the tab window's group first (top-left), followed by the bot window's visible group.
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'group-popped' },
      second: { type: 'leaf', groupId: 'group-visible' }
    }
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: BOT_WINDOW,
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: HOME,
              botId: 'bot-1'
            }
          ]
        },
        {
          windowKey: TAB_WINDOW,
          windowNumber: 3,
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: HOME,
              groupId: 'group-popped'
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, HOME)]: BOT_WINDOW
      }
    }

    const excluded = claimedElsewhereGroupIds(snapshot, LOCAL_EXECUTION_HOST_ID, HOME, BOT_WINDOW)
    expect(excluded).toEqual(new Set(['group-popped']))

    // Home is already first in the bot window's visible group: no move toward group-popped.
    expect(
      botHomeTabMove(
        {
          unifiedTabsByWorktree: { [HOME]: [poppedSideTab, homeTab, otherTab] },
          groupsByWorktree: {
            [HOME]: [
              makeGroup('group-popped', ['tab-side']),
              makeGroup('group-visible', ['tab-home', 'tab-other'])
            ]
          },
          layoutByWorktree: { [HOME]: layout }
        },
        HOME,
        BOT,
        () => true,
        excluded
      )
    ).toBeNull()

    // When Home falls behind otherTab in the visible group, it reorders within group-visible only.
    expect(
      botHomeTabMove(
        {
          unifiedTabsByWorktree: { [HOME]: [poppedSideTab, otherTab, homeTab] },
          groupsByWorktree: {
            [HOME]: [
              makeGroup('group-popped', ['tab-side']),
              makeGroup('group-visible', ['tab-other', 'tab-home'])
            ]
          },
          layoutByWorktree: { [HOME]: layout }
        },
        HOME,
        BOT,
        () => true,
        excluded
      )
    ).toEqual({
      kind: 'order',
      groupId: 'group-visible',
      tabOrder: ['tab-home', 'tab-other']
    })

    // With no group claims, returns undefined on the fast path.
    expect(
      claimedElsewhereGroupIds(
        { claims: [], ownerByWorkspace: {} },
        LOCAL_EXECUTION_HOST_ID,
        HOME,
        MAIN_WINDOW_KEY
      )
    ).toBeUndefined()
  })
})
