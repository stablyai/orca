import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { structuredAgentSessionPaneLeaf } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../sidebar/SidebarBotsSection'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import type { BotFolder } from './bot-sidebar-folders'

const NOW = Date.now()
const bot = (id: string, name: string, avatar: Parameters<typeof mascotAvatar>[0], order: number) =>
  makeTestBot({
    id,
    name,
    avatar: mascotAvatar(avatar),
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order
  })
const bots = [
  bot('chief', 'Chief of staff', 'K2', 0),
  bot('assistant', 'Personal assistant', 'H1', 1),
  bot('speed', 'Speed improvements', 'B1', 2),
  bot('design', 'Design review', 'F1', 3),
  bot('triage', 'Issue triage', 'K2', 4),
  bot('launch', 'Launch posts and weekly digest', 'H1', 5),
  bot('brand', 'Brand voice', 'B1', 6),
  bot('community', 'Community manager', 'F1', 7)
]
const keyOf = (id: string) => botSidebarEntryKey(bots.find((each) => each.id === id)!)
const folder = (name: string, emoji: string, folded: boolean, ids: string[]): BotFolder => ({
  id: name,
  name,
  icon: { type: 'emoji', emoji },
  folded,
  keys: ids.map(keyOf)
})
const layout = {
  folders: [
    folder('Product and design', '🧑‍🎨', true, ['design']),
    folder('Engineering', '🔨', true, ['triage']),
    folder('Marketing', '📣', false, ['launch', 'brand', 'community'])
  ],
  loose: []
}
const counts = { chief: 10, assistant: 9, speed: 1, design: 3, triage: 140, brand: 1 }

const status = (
  id: string,
  state: AgentStatusEntry['state'],
  minutes: number,
  text: string
): AgentStatusEntry => ({
  paneKey: chatPaneKey(`chat-${id}`),
  worktreeId: folderWorkspaceKey(`fw-${id}`),
  agentType: 'claude',
  prompt: '',
  state,
  updatedAt: NOW - minutes * 60_000,
  stateStartedAt: NOW - minutes * 60_000,
  stateHistory: [],
  lastAssistantMessage: text
})
const statuses = [
  status('launch', 'done', 60, 'I’ll check for activity on the launch thread'),
  status('community', 'working', 1, 'I’ll check the current time')
]

const sidebar = (width: number, foldersOn = true) =>
  defineFixture({
    width,
    store: {
      folderWorkspaces: bots.map((each) =>
        makeFolderWorkspace({
          id: each.folderWorkspaceId,
          projectGroupId: 'bots',
          name: each.name,
          folderPath: `/home/me/.orca/bots/${each.id}`,
          isUnread: each.id === 'chief' || each.id === 'launch'
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(statuses.map((entry) => [entry.paneKey, entry]))
    },
    setup: () => {
      if (foldersOn) {
        localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
      } else {
        localStorage.removeItem(BOT_FOLDER_KEY)
      }
      notifyBotFolders()
      stubBots(bots, undefined, {
        results: {
          'bots.list': { bots, needsYou: counts, needsYouAt: NOW },
          'bots.upNext.unseen': { unseen: { assistant: 4, speed: 5, launch: 1 } }
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })

export const grouped = sidebar(240)
export const groupedWide = sidebar(320)
export const ungrouped = sidebar(240, false)

/** A chat's pane key for a session id (same hash as chatPaneKey, without a cache). */
const sessionPaneKey = (sessionId: string): string =>
  `structured-agent-session-${sessionId}:${structuredAgentSessionPaneLeaf(sessionId)}`

const statusOn = (
  sessionId: string,
  homeId: string,
  state: AgentStatusEntry['state'],
  ageMinutes: number,
  endedMinutes?: number
): AgentStatusEntry => ({
  paneKey: sessionPaneKey(sessionId),
  worktreeId: folderWorkspaceKey(`fw-${homeId}`),
  agentType: 'claude',
  prompt: '',
  state,
  updatedAt: NOW - ageMinutes * 60_000,
  stateStartedAt: NOW - ageMinutes * 60_000,
  stateHistory: [],
  lastAssistantMessage: '',
  ...(endedMinutes === undefined ? {} : { turnEndedAt: NOW - endedMinutes * 60_000 })
})

// v15-v17 fixture seed: folder A (launch) has a needs-you bot, a working bot with two working
// sessions (main chat + a branch) and one unread finished session; folder B (brand) has nothing
// running, so G hides it. `community` is a second working bot in A.
const seedBots = bots
const seedFolders: BotFolder[] = [
  folder('Alpha', '🅰️', false, ['launch', 'brand']),
  folder('Beta', '🅱️', false, ['community', 'design']),
  folder('Gamma', '🇬', true, ['triage'])
]
const seedLayout = { folders: seedFolders, loose: [] }
const seedStatuses: AgentStatusEntry[] = [
  statusOn('s-launch-main', 'launch', 'working', 0),
  statusOn('s-launch-branch', 'launch', 'working', 0),
  statusOn('s-launch-done', 'launch', 'done', 5, 4),
  statusOn('s-community-main', 'community', 'working', 0)
]
const seedUnread = { [sessionPaneKey('s-launch-done')]: 'agent-completion' as const }
// A finished chat row stays in the projection only while a unified tab represents its conversation.
const seedTabs = {
  [folderWorkspaceKey('fw-launch')]: [
    {
      id: 'tab-s-launch-done',
      entityId: 's-launch-done',
      groupId: 'g-launch',
      worktreeId: folderWorkspaceKey('fw-launch'),
      executionHostId: 'local' as const,
      contentType: 'agent-session' as const,
      agentSessionAgent: 'claude',
      label: 'Launch follow-up',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW - 10 * 60_000
    }
  ]
}

function seedFixture(width: number, interact?: (frame: HTMLElement) => void | Promise<void>) {
  return defineFixture({
    width,
    store: {
      folderWorkspaces: seedBots.map((each) =>
        makeFolderWorkspace({
          id: each.folderWorkspaceId,
          projectGroupId: 'bots',
          name: each.name,
          folderPath: `/home/me/.orca/bots/${each.id}`,
          isUnread: false
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(
        seedStatuses.map((entry) => [entry.paneKey, entry])
      ),
      unreadAgentCompletionPanes: seedUnread,
      unifiedTabsByWorktree: seedTabs
    },
    setup: () => {
      localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(seedLayout))
      notifyBotFolders()
      stubBots(seedBots, undefined, {
        results: {
          'bots.list': { bots: seedBots, needsYou: { launch: 1 }, needsYouAt: NOW },
          'bots.upNext.unseen': { unseen: {} }
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    ),
    ...(interact ? { interact } : {})
  })
}

const clickBadge = async (frame: HTMLElement, folder: string, badge: string) => {
  const row = frame.querySelector(`[data-bot-folder="${folder}"]`)
  const button = row?.querySelector<HTMLButtonElement>(`[data-bot-badge="${badge}"]`)
  button?.click()
  await new Promise((resolve) => setTimeout(resolve, 120))
}

export const seedPlain = seedFixture(320)
export const seedGlobal = seedFixture(320, (frame) => clickBadge(frame, 'Beta', 'running-bots'))
export const seedFolder = seedFixture(320, (frame) => clickBadge(frame, 'Beta', 'running-sessions'))
export const seedBoth = seedFixture(320, async (frame) => {
  await clickBadge(frame, 'Beta', 'running-bots')
  await clickBadge(frame, 'Beta', 'running-sessions')
})
export const seedCollapsed = seedFixture(320, async (frame) => {
  const button = frame.querySelector<HTMLButtonElement>('[data-bot-collapse-all]')
  button?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
})
// B2: Beta is narrowed to its working bot (community), then the working bot switches to design
// while the source row stays the same; Beta must show only Design review, not the stale community.
export const seedNarrowSwitch = seedFixture(320, async (frame) => {
  await clickBadge(frame, 'Beta', 'running-sessions')
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(
      [
        statusOn('s-community-main', 'community', 'done', 1),
        statusOn('s-design-main', 'design', 'working', 0)
      ].map((entry) => [entry.paneKey, entry])
    )
  })
  await new Promise((resolve) => setTimeout(resolve, 150))
})

// v6 S-DOT-7: under G a folder with no running bot but a needs-you badge stays as a badge-only row.
// Delta holds only `assistant` (needs you, nothing running) and is folded: G keeps its row with no
// member line and its folded state; Alpha and Beta stay as running hits.
const dot7Folders: BotFolder[] = [
  folder('Alpha', '🅰️', false, ['launch', 'brand']),
  folder('Beta', '🅱️', false, ['community', 'design']),
  folder('Delta', '🇩', true, ['assistant'])
]
function dot7Fixture(width: number, interact?: (frame: HTMLElement) => void | Promise<void>) {
  return defineFixture({
    width,
    store: {
      folderWorkspaces: seedBots.map((each) =>
        makeFolderWorkspace({
          id: each.folderWorkspaceId,
          projectGroupId: 'bots',
          name: each.name,
          folderPath: `/home/me/.orca/bots/${each.id}`,
          isUnread: false
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(
        seedStatuses.map((entry) => [entry.paneKey, entry])
      ),
      unreadAgentCompletionPanes: seedUnread,
      unifiedTabsByWorktree: seedTabs
    },
    setup: () => {
      localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders: dot7Folders, loose: [] }))
      notifyBotFolders()
      stubBots(seedBots, undefined, {
        results: {
          'bots.list': { bots: seedBots, needsYou: { launch: 1, assistant: 2 }, needsYouAt: NOW },
          'bots.upNext.unseen': { unseen: {} }
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    ),
    ...(interact ? { interact } : {})
  })
}

export const seedDot7 = dot7Fixture(320, (frame) => clickBadge(frame, 'Beta', 'running-bots'))
export const seedDot7Plain = dot7Fixture(320)
