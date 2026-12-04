import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSquad } from '../../../../shared/bots/bot-squads'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'
import { BotSquadDialog } from './BotSquadDialog'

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
    createdAt: 100 + sidebarOrder,
    updatedAt: 100 + sidebarOrder
  }
}

const BOTS: Bot[] = [
  makeBot('copilot', 'Peter Copilot', 'D1', 0),
  makeBot('vs-leader', 'VideoStudio Leader', 'H1', 1),
  makeBot('vs-product', 'VideoStudio Product', 'B1', 2),
  makeBot('vs-delivery', 'VideoStudio Delivery', 'F1', 3),
  makeBot('vs-qa', 'VideoStudio QA', 'K2', 4),
  makeBot('moodio-lead', 'Moodio Lead', 'J1', 5),
  makeBot('moodio-dev', 'Moodio Delivery', 'M1', 6),
  makeBot('moodio-qa', 'Moodio QA', 'I1', 7),
  makeBot('limfx-lead', 'Limfx Leader', 'A1', 8),
  makeBot('limfx-be', 'Limfx Backend', 'E1', 9),
  makeBot('limfx-fe', 'Limfx Frontend', 'G1', 10),
  makeBot('limfx-qa', 'Limfx QA', 'L2', 11)
]

const VIDEO_GROUP: BotGroup = {
  id: 'group-videostudio',
  name: 'VideoStudio Team',
  hostId: 'local',
  folder: 'group-videostudio',
  folderWorkspaceId: 'fw-group-videostudio',
  members: [
    { botId: 'vs-leader', sessionId: 'chat-vs-leader' },
    { botId: 'vs-product', sessionId: 'chat-vs-product' },
    { botId: 'vs-delivery', sessionId: 'chat-vs-delivery' },
    { botId: 'vs-qa', sessionId: 'chat-vs-qa' }
  ],
  replyMode: { kind: 'mentions' },
  latest: {
    authorName: 'VideoStudio Leader',
    text: 'Draft PR ready for review on #53667',
    at: Date.now() - 3 * 60_000
  },
  revision: 1,
  sidebarOrder: 1,
  createdAt: 200
}

const SQUADS: BotSquad[] = [
  {
    id: 'sq-videostudio',
    name: 'VideoStudio Squad',
    memberKeys: ['local/vs-leader', 'local/vs-product', 'local/vs-delivery', 'local/vs-qa'],
    groupKey: 'local/group-videostudio',
    sidebarOrder: 1,
    createdAt: 300
  },
  {
    id: 'sq-moodio',
    name: 'Moodio Squad',
    memberKeys: ['local/moodio-lead', 'local/moodio-dev', 'local/moodio-qa'],
    sidebarOrder: 2,
    createdAt: 200
  },
  {
    id: 'sq-limfx',
    name: 'Limfx Squad',
    memberKeys: ['local/limfx-lead', 'local/limfx-be', 'local/limfx-fe', 'local/limfx-qa'],
    sidebarOrder: 3,
    createdAt: 100
  }
]

function statusEntry(owner: Bot, state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    paneKey: chatPaneKey(`chat-${owner.id}`),
    worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
    agentType: 'claude',
    prompt: '',
    state,
    updatedAt: Date.now(),
    stateStartedAt: Date.now(),
    stateHistory: []
  }
}

const FOLDER_WORKSPACES = [
  ...BOTS.map((owner) =>
    makeFolderWorkspace({
      id: owner.folderWorkspaceId,
      projectGroupId: 'bots',
      name: owner.name,
      folderPath: `/home/me/.orca/bots/${owner.folder}`,
      isUnread: owner.id === 'vs-delivery' || owner.id === 'moodio-qa'
    })
  ),
  makeFolderWorkspace({
    id: VIDEO_GROUP.folderWorkspaceId,
    projectGroupId: 'bots',
    name: VIDEO_GROUP.name,
    folderPath: '/home/me/.orca/bots/groups/group-videostudio'
  })
]

const AGENT_STATUSES = acceptedAgentStatuses(
  [
    statusEntry(BOTS[3]!, 'working'),
    statusEntry(BOTS[6]!, 'waiting'),
    statusEntry(BOTS[9]!, 'working')
  ].map((entry) => [entry.paneKey, entry])
)

function setupBotsAndGroups(): void {
  stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: [VIDEO_GROUP] } } })
  publishBotGroups([VIDEO_GROUP], 'local')
}

/** BEFORE: 12 role bots + group chat in one flat, ungrouped sidebar list. */
export const beforeFlatList = defineFixture({
  width: 280,
  store: {
    collapsedGroups: new Set<string>(),
    folderWorkspaces: FOLDER_WORKSPACES,
    agentStatusByPaneKey: AGENT_STATUSES,
    botSquads: [],
    botSquadFolds: {}
  },
  setup: setupBotsAndGroups,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-worktree-sidebar pb-2 text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
})

/** AFTER: standalone Copilot, expanded VideoStudio Squad with Squad Chat, collapsed Moodio (Needs you) & Limfx (working) Squads. */
export const afterSquads = defineFixture({
  width: 280,
  store: {
    collapsedGroups: new Set<string>(),
    folderWorkspaces: FOLDER_WORKSPACES,
    agentStatusByPaneKey: AGENT_STATUSES,
    botSquads: SQUADS,
    botSquadFolds: {
      'sq-videostudio': 'open',
      'sq-moodio': 'folded',
      'sq-limfx': 'folded'
    }
  },
  setup: setupBotsAndGroups,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-worktree-sidebar pb-2 text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
})

/** AFTER: Edit Squad dialog showing member selection and optional linked Squad Chat. */
export const editSquadDialog = defineFixture({
  width: 520,
  store: {
    botSquads: SQUADS,
    botSquadFolds: {}
  },
  setup: setupBotsAndGroups,
  render: () => (
    <div className="min-h-[560px] bg-background">
      <BotSquadDialog
        mode={{ kind: 'edit', squad: SQUADS[0]! }}
        bots={BOTS}
        groups={[VIDEO_GROUP]}
        onClose={() => {}}
      />
    </div>
  )
})
