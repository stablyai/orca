import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { mascotAvatar } from '#shared/bot-avatar'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarView
} from '#shared/bots/sidebar/bot-sidebar-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSplit } from '@/components/sidebar/SidebarBotsSplit'
import { saveBotPins } from './ordering/bot-pins'
import { SidebarBotsSection } from './SidebarBotsSection'

const NOW = Date.now()
const bot = (
  id: string,
  name: string,
  avatar: Parameters<typeof mascotAvatar>[0],
  sidebarOrder: number,
  paused = false
) =>
  makeTestBot({
    id,
    name,
    avatar: mascotAvatar(avatar),
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `chat-${id}`,
    sidebarOrder,
    paused
  })
const bots = [
  bot('review', 'Reviewer', 'K2', 0),
  bot('build', 'Build monitor', 'F1', 1),
  bot('docs', 'Docs writer', 'H1', 2),
  bot('triage', 'Triage', 'B1', 3),
  bot('old', 'Old helper', 'M1', 4, true),
  bot('deploy', 'Deployer', 'K2', 5)
]
const group = (id: string, name: string, order: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  createdAt: order,
  members: ['review', 'build'].map((botId) => ({ botId, sessionId: `room-${id}-${botId}` })),
  replyMode: { kind: 'all' },
  latest: { authorName: 'Reviewer', text: '@Build monitor is main green?', at: NOW - 120_000 }
})
const groups = [group('infra', 'Infra crew', 1), group('launch', 'Launch crew', 2)]
const status = (
  sessionId: string,
  home: string,
  state: AgentStatusEntry['state']
): AgentStatusEntry => ({
  paneKey: chatPaneKey(sessionId),
  worktreeId: folderWorkspaceKey(`fw-${home}`),
  agentType: 'claude',
  prompt: '',
  state,
  updatedAt: NOW,
  stateStartedAt: NOW,
  stateHistory: []
})
const statuses = [
  status('chat-build', 'build', 'working'),
  status('chat-triage', 'triage', 'waiting'),
  status('room-infra-build', 'infra', 'working'),
  {
    ...status('chat-deploy', 'deploy', 'done'),
    mainAgent: { state: 'done' as const, outcome: 'failure' as const, stateStartedAt: NOW }
  }
]

const settle = (ms = 80): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Opens search and picks statuses from its filter menu. */
async function filterBy(frame: HTMLElement, picks: string[], close: boolean): Promise<void> {
  frame.querySelector<HTMLButtonElement>('[data-bot-sidebar-search-toggle]')?.click()
  await settle()
  const trigger = frame.querySelector<HTMLButtonElement>(
    '[data-bot-sidebar-search] [aria-haspopup="menu"]'
  )
  trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await settle()
  for (const pick of picks) {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
      (entry) => entry.textContent === pick
    )
    if (item?.getAttribute('aria-checked') === 'false') {
      item.click()
    }
    await settle()
  }
  if (close) {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    await settle(300)
  }
}

function scene(
  interact?: (frame: HTMLElement) => Promise<void>,
  view: Partial<BotSidebarView> = {},
  pins: readonly string[] = []
) {
  return defineFixture({
    width: 320,
    store: {
      sidebarBotsHeight: 4000,
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view },
      folderWorkspaces: [...bots, ...groups].map((each) =>
        makeFolderWorkspace({
          id: each.folderWorkspaceId,
          projectGroupId: 'bots',
          name: each.name,
          folderPath: `/home/me/.orca/bots/${each.id}`,
          isUnread: false
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(statuses.map((entry) => [entry.paneKey, entry]))
    },
    setup: () => {
      stubBots(bots, undefined, { results: { 'bots.groups.list': { groups } } })
      publishBotGroups(groups)
      saveBotPins(() => ({ keys: pins, folded: false }))
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ height: 560 }}
        >
          <SidebarBotsSplit projectsCollapsed>
            <SidebarBotsSection onOpenBot={() => {}} />
          </SidebarBotsSplit>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact
  })
}

export const menu = scene((frame) => filterBy(frame, ['Working'], false))
export const working = scene((frame) => filterBy(frame, ['Working'], true))
export const failed = scene((frame) => filterBy(frame, ['Failed'], true))
const PINS = ['local/review', 'local/deploy']
export const pinnedFailed = scene(undefined, {}, PINS)
export const failedHidden = scene(undefined, { hideFailedBots: true }, PINS)
export const idle = scene((frame) => filterBy(frame, ['Idle'], true))
export const paused = scene((frame) => filterBy(frame, ['Paused'], true))
