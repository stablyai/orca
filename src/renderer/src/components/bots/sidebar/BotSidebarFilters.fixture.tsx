import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { mascotAvatar } from '#shared/bot-avatar'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { BOT_FOLDER_KEY } from '../folders/bot-folder-preference'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import { SidebarBotsSection } from './SidebarBotsSection'

const bot = (id: string, name: string, avatar: Parameters<typeof mascotAvatar>[0]) =>
  makeTestBot({ id, name, avatar: mascotAvatar(avatar), folderWorkspaceId: `home-${id}` })
const awake = bot('release', 'Release captain', 'K2')
const sleeping = [
  bot('notes', 'Release notes', 'H1'),
  bot('docs', 'Docs keeper', 'B1'),
  bot('bugs', 'Bug hunter', 'F1')
]
const bots = [awake, ...sleeping]
const folders = [
  { id: 'launch', name: 'Launch', icon: 'Megaphone', folded: true, keys: [awake, sleeping[0]!] },
  { id: 'upkeep', name: 'Upkeep', icon: 'Layers', folded: true, keys: sleeping.slice(1) }
].map((folder) => ({ ...folder, keys: folder.keys.map(botSidebarEntryKey) }))

/** The Bots section with Hide sleeping bots on: only the unread bot is awake. */
const hidingSleeping = (query?: string) =>
  defineFixture({
    width: 280,
    store: {
      collapsedGroups: new Set(),
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, hideSleepingBots: true },
      folderWorkspaces: bots.map(({ folderWorkspaceId, name, id }) =>
        makeFolderWorkspace({ id: folderWorkspaceId, name, isUnread: id === awake.id })
      )
    },
    setup: () => {
      localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders, loose: [] }))
      setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
      stubBots(bots)
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex h-[200px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => undefined} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      if (!query) {
        return
      }
      frame.querySelector<HTMLElement>('button[aria-label="Search bots"]')?.click()
      let input: HTMLInputElement | null = null
      while (!(input = frame.querySelector('input[type="search"]'))) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      input.focus()
      document.execCommand('insertText', false, query)
    }
  })

export const folderCounts = hidingSleeping()
export const searchOnlyHidden = hidingSleeping('Docs keeper')
export const searchSomeHidden = hidingSleeping('Release')
