import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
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

const sidebar = (width: number, foldersOn = true, team?: 'expanded' | 'collapsed') =>
  defineFixture({
    width,
    interact: () => {
      if (team === 'expanded') {
        const toggle = Array.from(document.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('Team')
        )
        if (!toggle) {
          throw new Error('Team control unavailable')
        }
        toggle.click()
      }
    },
    store: {
      settings: {
        ...getDefaultSettings('/home/me'),
        botTeam: team
          ? { ceo: 'chief', members: ['assistant', 'design', 'community', 'speed', 'launch'] }
          : null
      },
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

export const ceo = sidebar(280, false, 'collapsed')
export const teamOpen = sidebar(280, false, 'expanded')
export const flat = sidebar(280, false)
