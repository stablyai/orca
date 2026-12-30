import { useState } from 'react'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { mascotAvatar, type BotMascotId } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import {
  BOTS_GROUP_KEY,
  PROJECTS_SECTION_GROUP_KEY
} from '#shared/sidebar-list/sections/group-keys'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { subscribeThroughCall } from '../../../component-fixtures/fixture-runtime-subscribe'
import { SidebarBotsSection } from '../../bots/sidebar/SidebarBotsSection'
import { SidebarBotsSplit, SidebarProjectsListSlot } from '../SidebarBotsSplit'
import { SidebarContentViewport } from '../SidebarContentViewport'
import {
  ARCHIVED,
  CLOSED,
  OPEN_THREADS,
  REPOS,
  WORKTREES
} from '../threads/unified/unified-thread-list-fixture-data'
import UnifiedThreadList from '../threads/unified/UnifiedThreadList'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from '../threads/unified/unified-threads-store'
import SidebarHeader from './SidebarHeader'
import SidebarNav from './SidebarNav'

const bot = (id: string, name: string, mascot: BotMascotId): Bot => ({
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
  createdAt: 1,
  updatedAt: 1
})
const BOTS = [
  bot('disk', 'Disk Space', 'D1'),
  bot('triage', 'Triage bot', 'K2'),
  bot('release', 'Release manager', 'H1')
]

type Options = {
  botsOpen?: boolean
  threadsFolded?: boolean
  /** Workspace cards instead of the thread list. */
  cards?: boolean
  /** No workspace was ever made. */
  fresh?: boolean
  /** Tasks and Automations sit under Search instead of on the app rail. */
  railOff?: boolean
  width?: number
}

function Sidebar({ folded }: { folded: boolean }): React.JSX.Element {
  const [collapseTarget, setCollapseTarget] = useState<HTMLDivElement | null>(null)
  return (
    <SidebarContentViewport>
      <SidebarNav />
      <SidebarBotsSplit projectsCollapsed={folded}>
        <SidebarBotsSection onOpenBot={() => {}} />
      </SidebarBotsSplit>
      <SidebarHeader
        collapsible
        onWorkspaceBoardMenuOpenChange={() => {}}
        projectsCollapseTarget={setCollapseTarget}
      />
      <SidebarProjectsListSlot botsShown collapsed={folded}>
        {folded ? null : <UnifiedThreadList collapseTarget={collapseTarget} />}
      </SidebarProjectsListSlot>
    </SidebarContentViewport>
  )
}

function sidebar(options: Options = {}) {
  const { threadsFolded: folded = false, width = 280 } = options
  return defineFixture({
    width: width + 120,
    setup: () => {
      stubBots(BOTS)
      Reflect.set(window.api.runtime, 'subscribe', subscribeThroughCall)
      useAppStore.setState({
        repos: REPOS,
        worktreesByRepo: options.fresh ? {} : WORKTREES,
        folderWorkspaces: BOTS.map((owner) =>
          makeFolderWorkspace({
            id: owner.folderWorkspaceId,
            projectGroupId: 'bots',
            name: owner.name,
            folderPath: `/home/me/.orca/bots/${owner.folder}`
          })
        ),
        collapsedGroups: new Set([
          ...(options.botsOpen ? [] : [BOTS_GROUP_KEY]),
          ...(folded ? [PROJECTS_SECTION_GROUP_KEY] : [])
        ]),
        activeView: 'terminal',
        settings: {
          ...getDefaultSettings('/home/test'),
          experimentalUnifiedSidebar: true,
          experimentalAppRail: options.railOff !== true,
          unifiedSidebarView: { workspaces: options.cards === true }
        }
      })
      useUnifiedThreads.setState({
        ...NO_UNIFIED_THREADS,
        actions: {
          open: () => {},
          archive: () => {},
          restore: () => {},
          remove: () => {},
          snooze: async () => true,
          wake: () => {}
        },
        threadPanes: new Map(OPEN_THREADS.map((thread) => [thread.paneKey, 'open'])),
        threads: OPEN_THREADS,
        closed: CLOSED,
        archived: ARCHIVED
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex h-140 flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ width }}
        >
          <Sidebar folded={folded} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  })
}

export const threads = sidebar()
export const botsOpen = sidebar({ botsOpen: true })
export const threadsFolded = sidebar({ threadsFolded: true })
export const cards = sidebar({ cards: true })
export const fresh = sidebar({ cards: true, fresh: true })
export const narrow = sidebar({ width: 220 })
export const railOff = sidebar({ railOff: true })
