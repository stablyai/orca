import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { BotSidebarSortBy } from '../../../../shared/bots/bot-sidebar-view'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

// Created times stand in for activity, so Recent ranks the rows apart from their saved order.
function bot(
  id: string,
  name: string,
  mascot: BotMascotId,
  sidebarOrder: number,
  createdAt: number,
  pinnedAt?: number
): Bot {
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
    ...(pinnedAt === undefined ? {} : { pinnedAt }),
    createdAt,
    updatedAt: createdAt
  }
}

const BOTS = [
  bot('disk', 'Disk Space', 'D1', 0, 50),
  bot('triage', 'Triage bot', 'K2', 1, 10, 1),
  bot('release', 'Release manager', 'H1', 2, 30, 2),
  bot('builder', 'Builder bot', 'F1', 3, 40)
]

const COUNCIL: BotGroup = {
  id: 'council',
  name: 'Council',
  hostId: 'local',
  revision: 1,
  folder: 'council',
  folderWorkspaceId: 'fw-council',
  createdAt: 20,
  sidebarOrder: 4,
  pinnedAt: 3,
  members: [],
  replyMode: { kind: 'mentions' }
}

// Triage bot is pinned and filed: it leads above the folders, and its folded folder counts the rest.
const FOLDERS = {
  folders: [
    {
      id: 'ops',
      name: 'Ops',
      icon: 'Wrench',
      folded: true,
      keys: [BOTS[1]!, BOTS[3]!].map(botSidebarEntryKey)
    },
    { id: 'infra', name: 'Infra', icon: 'Box', folded: false, keys: [botSidebarEntryKey(BOTS[0]!)] }
  ],
  loose: []
}

function scene(sortBy: BotSidebarSortBy, folders = false) {
  return {
    width: 300,
    store: {
      collapsedGroups: new Set<string>(),
      botSidebarView: {
        sortBy,
        hidePausedBots: false,
        hideSleepingBots: false,
        hideSharedBots: false,
        hideSleepingWorkers: false,
        hidePoppedOutBots: false
      },
      folderWorkspaces: [...BOTS, COUNCIL].map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`
        })
      )
    },
    setup: () => {
      if (folders) {
        localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(FOLDERS))
      } else {
        localStorage.removeItem(BOT_FOLDER_KEY)
      }
      notifyBotFolders()
      setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
      stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: [COUNCIL] } } })
      publishBotGroups([COUNCIL])
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex h-[420px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  }
}

function openMenuOn(name: string) {
  return async (frame: HTMLElement): Promise<void> => {
    const row = [...frame.querySelectorAll<HTMLElement>('[data-worktree-card-surface]')].find(
      (surface) => surface.textContent?.includes(name)
    )
    const box = row?.getBoundingClientRect()
    row?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: (box?.left ?? 0) + 40,
        clientY: (box?.top ?? 0) + 12
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/** Manual: the pinned bots and group lead in their saved order, each with a pin, then a divider. */
export const manual = defineFixture(scene('manual'))
/** Recent: pinned rows still lead, each part ranked by Recent. */
export const recent = defineFixture(scene('recent'))
/** With folders: pinned rows lead above them, a filed one too, and its folder lists the rest. */
export const aboveFolders = defineFixture(scene('recent', true))
/** A pinned row's menu offers Unpin next to Rename. */
export const pinnedRowMenu = defineFixture({
  ...scene('manual'),
  interact: openMenuOn('Triage bot')
})
/** An unpinned row's menu offers Pin. */
export const unpinnedRowMenu = defineFixture({
  ...scene('manual'),
  interact: openMenuOn('Disk Space')
})
