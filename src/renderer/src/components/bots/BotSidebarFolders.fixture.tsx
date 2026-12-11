import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'
import {
  BOT_SIDEBAR_UNGROUPED_FOLDER_ID,
  DEFAULT_BOT_SIDEBAR_FOLDERS,
  type BotSidebarFolders
} from '../../../../shared/bots/bot-sidebar-folders'

function bot(id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot {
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

const BOTS = [
  bot('lead', 'Lead', 'D1', 0),
  bot('dev', 'Developer', 'K2', 1),
  bot('review', 'Code review', 'H1', 2),
  bot('security', 'Security check', 'F1', 3),
  bot('shop', 'Shop helper', 'M1', 4),
  bot('notes', 'Notes bot', 'D1', 5),
  bot('scratch', 'Scratch', 'K2', 6)
]

const key = (id: string): string => `local/${id}`

function folders(collapsedOther: boolean): BotSidebarFolders {
  return {
    folders: [
      {
        id: BOT_SIDEBAR_UNGROUPED_FOLDER_ID,
        name: '',
        collapsed: false,
        keys: []
      },
      {
        id: 'p1',
        name: 'Photo app',
        collapsed: false,
        keys: [key('lead'), key('dev'), key('review'), key('security')]
      },
      {
        id: 'p2',
        name: 'Online shop',
        collapsed: collapsedOther,
        keys: [key('shop'), key('notes')]
      },
      { id: 'p3', name: 'Favorites', collapsed: false, keys: [] }
    ]
  }
}

function sidebar(state: BotSidebarFolders) {
  return defineFixture({
    width: 300,
    store: {
      botSidebarFolders: state,
      folderWorkspaces: BOTS.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          // An unread bot in the folded folder shows on its header.
          isUnread: owner.id === 'notes'
        })
      )
    },
    setup: () => stubBots(BOTS),
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ height: 640 }}
        >
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** No folders yet: the flat list, exactly as before folders existed. */
export const noFolders = sidebar(DEFAULT_BOT_SIDEBAR_FOLDERS)
/** Folders by project: Ungrouped, a project's bots, an empty folder. */
export const expanded = sidebar(folders(false))
/** A folded folder: its header carries its members' unread count. */
export const oneFolded = sidebar(folders(true))
