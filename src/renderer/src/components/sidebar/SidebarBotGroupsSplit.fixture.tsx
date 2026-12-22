import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../bots/SidebarBotsSection'
import { SidebarBotGroupsSection } from '../bots/SidebarBotGroupsSection'
import {
  SidebarBotGroupsSplit,
  SidebarBotsSplit,
  SidebarProjectsListSlot
} from './SidebarBotsSplit'
import { SidebarContentViewport } from './SidebarContentViewport'
import SidebarHeader from './chrome/SidebarHeader'

function makeBot(id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot {
  return {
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
    chatSessionId: `chat-${id}`,
    sidebarOrder,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeGroup(
  id: string,
  name: string,
  memberBotIds: string[],
  sidebarOrder: number
): BotGroup {
  return {
    id,
    name,
    hostId: 'local',
    revision: 1,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    members: memberBotIds.map((botId) => ({ botId, sessionId: `sess-${id}-${botId}` })),
    replyMode: { kind: 'mentions' },
    sidebarOrder,
    createdAt: 1
  }
}

const BOTS = [
  makeBot('chief', 'chief-assistant-bot', 'D1', 0),
  makeBot('radar', 'brief-radar-bot', 'K2', 1),
  makeBot('curator', 'memory-curator-bot', 'H1', 2),
  makeBot('visual', 'visual-report-bot', 'F1', 3)
]

const GROUPS = [
  makeGroup('group-research', 'Research Council', ['chief', 'radar', 'curator'], 0),
  makeGroup('group-delivery', 'Delivery Squad', ['chief', 'visual'], 1)
]

function ProjectsStandIn(): React.JSX.Element {
  return (
    <div className="worktree-sidebar-scrollbar h-full overflow-y-auto overflow-x-hidden pl-1">
      {['orca', 'lightning-lm', 'paper-ral-v7'].map((name) => (
        <div
          key={name}
          className="my-0.5 rounded-md bg-worktree-sidebar-accent px-2 py-1.5 text-xs"
        >
          {name}
        </div>
      ))}
    </div>
  )
}

function SplitSidebarFrame(): React.JSX.Element {
  return (
    <div
      className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
      style={{ height: 560 }}
    >
      <SidebarContentViewport>
        <SidebarBotsSplit>
          <SidebarBotsSection onOpenBot={() => {}} reorderable />
        </SidebarBotsSplit>
        <SidebarBotGroupsSplit>
          <SidebarBotGroupsSection onOpenBot={() => {}} reorderable />
        </SidebarBotGroupsSplit>
        <SidebarHeader collapsible reorderable onWorkspaceBoardMenuOpenChange={() => {}} />
        <SidebarProjectsListSlot botsShown>
          <ProjectsStandIn />
        </SidebarProjectsListSlot>
      </SidebarContentViewport>
    </div>
  )
}

function makeSplitFixture(groups: BotGroup[]) {
  const homes = [
    ...BOTS.map((owner) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/home/me/.orca/bots/${owner.folder}`
      })
    ),
    ...groups.map((group) =>
      makeFolderWorkspace({
        id: group.folderWorkspaceId,
        projectGroupId: 'bots',
        name: group.name,
        folderPath: `/home/me/.orca/bots/${group.folder}`
      })
    )
  ]
  return defineFixture({
    width: 300,
    store: {
      sidebarBotsHeight: 190,
      sidebarBotGroupsHeight: 150,
      activeWorkspaceKey: folderWorkspaceKey('fw-chief'),
      folderWorkspaces: homes
    },
    setup: () => {
      publishBotGroups(groups)
      stubBots(BOTS, undefined, {
        results: { 'bots.groups.list': { groups } }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <SplitSidebarFrame />
      </ConfirmationDialogProvider>
    )
  })
}

/** Independent Bots and Bot Groups sections above Projects, both populated. */
export const withGroups = makeSplitFixture(GROUPS)
/** Independent Bots section and always-visible Bot Groups section with 0-group empty hint. */
export const emptyGroups = makeSplitFixture([])
