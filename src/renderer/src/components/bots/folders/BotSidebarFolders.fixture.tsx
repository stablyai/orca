import { setRendererUiLanguage } from '@/i18n/i18n'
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
import { dividerKey, type BotFolder, type FolderLayout } from './bot-sidebar-folders'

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
const layout: FolderLayout = {
  folders: [
    folder('Product and design', '🧑‍🎨', true, ['design']),
    folder('Engineering', '🔨', true, ['triage']),
    folder('Marketing', '📣', false, ['launch', 'brand', 'community'])
  ],
  loose: []
}
const dividersLayout: FolderLayout = {
  folders: [],
  loose: [
    keyOf('chief'),
    keyOf('assistant'),
    dividerKey('eng'),
    keyOf('speed'),
    keyOf('design'),
    keyOf('triage'),
    dividerKey('plain'),
    keyOf('launch'),
    keyOf('brand'),
    keyOf('community')
  ],
  dividers: [{ id: 'eng', label: 'Engineering' }, { id: 'plain' }]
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

const sidebar = (
  width: number,
  storedLayout: FolderLayout | null = layout,
  interact?: Parameters<typeof defineFixture>[0]['interact']
) =>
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
      if (storedLayout) {
        localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(storedLayout))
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
    interact: async (frame) => {
      await setRendererUiLanguage('en')
      await interact?.(frame)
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
export const ungrouped = sidebar(240, null)
export const withDividers = sidebar(240, dividersLayout)
export const withDividersMenuOpen = sidebar(240, dividersLayout, (frame) => {
  const trigger = frame.querySelector<HTMLElement>(
    '[data-bot-divider="eng"] button[aria-haspopup="menu"]'
  )
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
})
export const withDividersEditing = sidebar(240, dividersLayout, (frame) => {
  const bar = frame.querySelector<HTMLElement>('[data-bot-divider="eng"] [data-bot-divider-bar]')
  bar?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
})
export const withDividersNewMenu = sidebar(240, dividersLayout, (frame) => {
  const trigger = frame.querySelector<HTMLElement>('[data-bot-new-menu]')
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
})
