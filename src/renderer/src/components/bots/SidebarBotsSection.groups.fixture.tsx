// The Bots section with two bot groups: each group one row of faces, its members under it while
// open, then the bots in no group.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { getBotGroupOpenKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'

const bot = (id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot => ({
  id,
  name,
  hostId: 'local',
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  agent: 'claude',
  avatar: mascotAvatar(mascot),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: `home-${id}`,
  sidebarOrder,
  createdAt: 1,
  updatedAt: 1
})

const group = (id: string, name: string, memberIds: string[], sidebarOrder: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  createdAt: 1,
  members: memberIds.map((botId) => ({ botId, sessionId: `${id}-${botId}` })),
  replyMode: { kind: 'all' },
  sidebarOrder
})

const BOTS = [
  bot('research-lead', 'Research lead', 'B1', 1),
  bot('web-scout', 'Web scout', 'G1', 2),
  bot('paper-reader', 'Paper reader', 'L2', 3),
  bot('fact-checker', 'Fact checker', 'M1', 4),
  bot('release-manager', 'Release manager', 'H1', 6),
  bot('changelog-writer', 'Changelog writer', 'E1', 7),
  bot('qa-runner', 'QA runner', 'H2', 8),
  bot('inbox-triage', 'Inbox triage', 'N1', 9),
  bot('daily-planner', 'Daily planner', 'P3', 10)
]
const GROUPS = [
  group(
    'group-research',
    'Research team',
    ['research-lead', 'web-scout', 'paper-reader', 'fact-checker'],
    0
  ),
  group('group-release', 'Release crew', ['release-manager', 'changelog-writer', 'qa-runner'], 5)
]
const UNREAD = new Set(['web-scout', 'changelog-writer'])

function groupsFixture(width: number, openGroupId: string | null) {
  return defineFixture({
    width,
    store: {
      folderWorkspaces: [...BOTS, ...GROUPS].map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          isUnread: UNREAD.has(owner.id)
        })
      ),
      ...(openGroupId ? { collapsedGroups: new Set([getBotGroupOpenKey(openGroupId)]) } : {})
    },
    setup: () => stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: GROUPS } } }),
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-sidebar py-2 text-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** Every group folded: one row each, a member's unread on its strip, the bots in no group below. */
export const folded = groupsFixture(261, null)

/** Research team open: its four bots one step in under it; Release crew stays one row. */
export const groupOpen = groupsFixture(261, 'local/group-research')

/** The sidebar's narrowest width with a group open: the strips slim down. */
export const narrow = groupsFixture(220, 'local/group-research')
