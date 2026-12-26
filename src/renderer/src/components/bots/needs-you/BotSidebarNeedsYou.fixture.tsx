import { setRendererUiLanguage } from '@/i18n/i18n'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { mascotAvatar } from '#shared/bot-avatar'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { getLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { chat } from '../sidebar/rows/bot-sidebar-entry-fixture'
import { BOT_FOLDER_KEY, notifyBotFolders } from '../folders/bot-folder-preference'
import { saveBotPins } from '../sidebar/ordering/bot-pins'
import type { BotFolder } from '../folders/bot-sidebar-folders'
import { SidebarBotsSection } from '../sidebar/SidebarBotsSection'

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
  bot('build', 'Build monitor', 'F1', 1),
  bot('ui', 'UI review', 'B1', 2),
  bot('api', 'API review', 'K2', 3),
  bot('notes', 'Release notes', 'H1', 4),
  bot('research', 'Research', 'H1', 5),
  bot('designer', 'Designer', 'K2', 6),
  bot('copy', 'Copy editor', 'F1', 7),
  bot('assistant', 'Research assistant', 'F1', 8)
]
const group = (id: string, name: string, members: string[], order: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  createdAt: order,
  members: members.map((botId) => ({ botId, sessionId: `room-${id}-${botId}` })),
  replyMode: { kind: 'all' }
})
const groups = [
  group('launch', 'Launch crew', ['chief', 'copy'], 1),
  group('platform', 'Platform team', ['build', 'api', 'ui'], 2)
]
const key = (id: string) => `local/${id}`

function imageIcon(): BotFolder['icon'] {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const paint = canvas.getContext('2d')
  if (paint) {
    paint.fillStyle = 'teal'
    paint.fillRect(0, 0, 64, 64)
    paint.fillStyle = 'gold'
    paint.beginPath()
    paint.arc(32, 32, 18, 0, Math.PI * 2)
    paint.fill()
  }
  return { type: 'image', src: canvas.toDataURL('image/png'), source: 'upload' }
}

const status = (
  paneSession: string,
  home: string,
  state: AgentStatusEntry['state'],
  text: string
): AgentStatusEntry => ({
  paneKey: chatPaneKey(paneSession),
  worktreeId: folderWorkspaceKey(`fw-${home}`),
  agentType: 'claude',
  prompt: '',
  state,
  updatedAt: NOW - 60_000,
  stateStartedAt: NOW - 60_000,
  stateHistory: [],
  lastAssistantMessage: text
})
const statuses = [
  status('chat-chief', 'chief', 'done', 'Morning summary ready'),
  status('chat-build', 'build', 'done', 'Build passed'),
  status('chat-ui', 'ui', 'waiting', 'Review the new navigation?'),
  status('chat-api', 'api', 'done', 'Ready to merge'),
  status('chat-notes', 'notes', 'done', 'Draft updated'),
  status('chat-assistant', 'assistant', 'working', 'Checking sources')
]

type Scene = {
  width?: number
  name?: string
  folded?: readonly string[]
  pins?: readonly string[]
  unread?: readonly string[]
  /** A bot whose chats are unfolded. */
  open?: string
  asks?: Record<string, number>
  roomAsks?: boolean
  language?: Parameters<typeof setRendererUiLanguage>[0]
  /** Focuses this folder's options, which shows them as hover does. */
  menuOf?: string
}

function scene({
  width = 300,
  name = 'Engineering',
  folded = ['product', 'marketing'],
  pins = ['local/chief', 'local/launch'],
  unread = [],
  open,
  asks = { research: 1, designer: 1, notes: 1, chief: 2 },
  roomAsks = false,
  language,
  menuOf
}: Scene = {}) {
  const homes = [...bots, ...groups]
  const entries = roomAsks
    ? [
        ...statuses,
        status('run-ui', 'ui', 'waiting', 'Keep the old route?'),
        status('room-platform-api', 'platform', 'waiting', 'Which region first?')
      ]
    : statuses
  return defineFixture({
    // The frame's own padding takes 32px, so the sidebar itself is `width`.
    width: width + 32,
    store: {
      activeView: 'terminal',
      activeWorktreeId: folderWorkspaceKey('fw-api'),
      activeWorkspaceKey: folderWorkspaceKey('fw-api'),
      collapsedGroups: new Set(
        bots
          .filter(({ id }) => id !== open)
          .map((each) => getLineageGroupKey(folderWorkspaceKey(each.folderWorkspaceId)))
      ),
      folderWorkspaces: homes.map((each) =>
        makeFolderWorkspace({
          id: each.folderWorkspaceId,
          projectGroupId: 'bots',
          name: each.name,
          folderPath: `/home/me/.orca/bots/${each.id}`,
          isUnread: unread.includes(each.id)
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(entries.map((entry) => [entry.paneKey, entry]))
    },
    setup: () => {
      const folder = (id: string, title: string, icon: BotFolder['icon'], keys: string[]) => ({
        id,
        name: title,
        icon,
        folded: folded.includes(id),
        keys: keys.map(key)
      })
      const folders: BotFolder[] = [
        folder('eng', name, 'Code', ['build', 'ui', 'platform', 'api']),
        folder('product', 'Product', imageIcon(), ['research', 'designer']),
        folder('marketing', 'Marketing', { type: 'emoji', emoji: '📣' }, ['copy']),
        folder('ops', 'Operations', { type: 'letters', text: 'OP' }, [])
      ]
      const loose = ['folder:eng', key('notes'), 'folder:product', 'folder:marketing', 'folder:ops']
      localStorage.setItem(
        BOT_FOLDER_KEY,
        JSON.stringify({ folders, loose: [...loose, key('assistant')] })
      )
      notifyBotFolders()
      saveBotPins(() => ({ keys: pins }))
      const at = Date.now()
      stubBots(bots, undefined, {
        results: {
          'bots.list': { bots, needsYou: asks, needsYouAt: at },
          'bots.groups.list': { groups },
          'bots.chats.own': { chats: {}, othersWork: {} },
          'bots.chatTree': {
            chats: [
              chat('home', 'Home Chat', 'home', {}, { tab: true, lastActiveAt: NOW }),
              chat(
                'asks',
                'Which layout ships?',
                'side',
                {},
                { tab: true, live: 'needs-you', lastActiveAt: NOW }
              )
            ],
            workspaceChats: {}
          }
        }
      })
      publishBots(bots, {
        threadReplies: false,
        webhooks: undefined,
        needsYou: asks,
        needsYouAt: at
      })
      publishBotGroups(groups)
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      if (language) {
        await setRendererUiLanguage(language)
      }
      if (menuOf) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
        frame
          .querySelector<HTMLElement>(`[data-bot-folder="${menuOf}"] [aria-haspopup="menu"]`)
          ?.focus()
      }
    }
  })
}

const LONG = 'Engineering infrastructure'
export const mixed = scene()
export const allFolded = scene({ folded: ['eng', 'product', 'marketing', 'ops'], unread: ['copy'] })
export const busy = scene({
  asks: { assistant: 138, build: 120, research: 1, designer: 1 },
  roomAsks: true
})
export const narrow = scene({ width: 220, name: LONG, asks: { build: 119, research: 1 } })
export const narrowMenu = scene({ width: 220, name: LONG, asks: { build: 119 }, menuOf: 'eng' })
export const menu = scene({ menuOf: 'eng' })
export const german = scene({ language: 'de', name: 'Infrastruktur und Entwicklung' })
export const germanNarrow = scene({ language: 'de', width: 220, name: 'Infrastruktur' })
export const russian = scene({ language: 'ru', asks: { build: 119 } })
/** A pinned folder, and a member pinned on its own: its ask shows once, on its own row. */
export const pinnedFolder = scene({ pins: ['local/chief', 'folder:eng', 'local/ui'] })
/** A working bot, a group chat and a folder, each with the pin mark after its name. */
export const pinnedKinds = scene({
  name: 'Engineering infrastructure',
  folded: ['eng', 'product', 'marketing'],
  pins: ['local/assistant', 'local/launch', 'folder:eng']
})
export const openChats = scene({ open: 'ui' })
export const openLastChats = scene({ open: 'api' })
