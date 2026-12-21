import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { BotSidebarSortBy } from '../../../../shared/bots/bot-sidebar-view'
import { cn } from '@/lib/class-names'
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
  // A room draws its members' faces; with none its picture is an empty gap.
  members: ['triage', 'release', 'builder'].map((botId) => ({ botId, sessionId: `room-${botId}` })),
  replyMode: { kind: 'mentions' }
}

// A fuller sidebar: two pinned foremen and a pinned room lead above the folders. Dev foreman is
// filed in Engineering, which lists and counts only its other bots.
const CREW = [
  bot('dev-foreman', 'Dev foreman', 'K2', 0, 90, 1),
  bot('release-foreman', 'Release foreman', 'H1', 1, 80, 2),
  bot('reviewer', 'Code reviewer', 'F1', 2, 70),
  bot('tests', 'Test runner', 'B1', 3, 60),
  bot('builds', 'Build watcher', 'D1', 4, 50),
  bot('inbox', 'Inbox sorter', 'A1', 5, 40),
  bot('docs', 'Docs keeper', 'G1', 6, 30),
  bot('newsletter', 'Newsletter writer', 'H1', 7, 20),
  bot('social', 'Social scheduler', 'F1', 8, 15),
  bot('trips', 'Trip planner', 'B1', 9, 12),
  bot('disk', 'Disk watcher', 'D1', 10, 10),
  bot('notes', 'Notes keeper', 'A1', 11, 5)
]

const STANDUP: BotGroup = {
  ...COUNCIL,
  id: 'standup',
  name: 'Standup room',
  folder: 'standup',
  folderWorkspaceId: 'fw-standup',
  sidebarOrder: 12,
  members: ['dev-foreman', 'release-foreman', 'reviewer'].map((botId) => ({
    botId,
    sessionId: `room-${botId}`
  }))
}

const keysOf = (...ids: string[]) =>
  ids.map((id) => botSidebarEntryKey(CREW.find((each) => each.id === id)!))

const FOLDERS = {
  folders: [
    {
      id: 'engineering',
      name: 'Engineering',
      icon: 'Wrench',
      color: '#3b82f6',
      folded: false,
      keys: keysOf('dev-foreman', 'reviewer', 'tests', 'builds')
    },
    {
      id: 'support',
      name: 'Support',
      icon: { type: 'letters', text: 'SU' },
      color: '#f97316',
      folded: false,
      keys: keysOf('inbox', 'docs')
    },
    {
      id: 'marketing',
      name: 'Marketing',
      icon: 'Megaphone',
      color: '#22c55e',
      folded: true,
      keys: keysOf('newsletter', 'social')
    },
    {
      id: 'personal',
      name: 'Personal',
      icon: 'Plane',
      color: '#a855f7',
      folded: false,
      keys: keysOf('trips')
    }
  ],
  loose: []
}

function scene(sortBy: BotSidebarSortBy, folders = false) {
  const bots = folders ? CREW : BOTS
  const room = folders ? STANDUP : COUNCIL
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
      folderWorkspaces: [...bots, room].map((owner) =>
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
      stubBots(bots, undefined, { results: { 'bots.groups.list': { groups: [room] } } })
      publishBotGroups([room])
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className={cn(
            'flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground',
            folders ? 'py-2' : 'h-[420px]'
          )}
        >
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
export const aboveFolders = defineFixture(scene('manual', true))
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
