import type React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../bots/SidebarBotsSection'
import { SidebarBotsSplit, SidebarProjectsListSlot } from './SidebarBotsSplit'
import SidebarHeader from './chrome/SidebarHeader'
import SidebarNav from './chrome/SidebarNav'
import { SidebarFooter } from './SidebarFooter'
import { SidebarTopBand } from './SidebarTopBand'
import { AppRail } from '../app-rail/AppRail'
import { AppShellLeftColumn } from '@/app-shell/chrome/AppShellLeftColumn'
import { useAppChromeLayout } from '@/app-shell/chrome/use-app-chrome-layout'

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
  bot('disk', 'Disk Space', 'D1', 0),
  bot('triage', 'Triage bot', 'K2', 1),
  bot('release', 'Release manager', 'H1', 2),
  bot('builder', 'Builder bot', 'F1', 3),
  bot('nudge', 'Nudge', 'M1', 4)
]

const WORKSPACES = [
  'fix-flaky-test',
  'update-install-docs',
  'perf-sweep',
  'sidebar-top',
  'release-notes',
  'harden-auth'
]

function ProjectsStandIn(): React.JSX.Element {
  return (
    <div className="worktree-sidebar-scrollbar h-full overflow-y-auto overflow-x-hidden pl-1">
      <div className="flex items-center justify-between px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-worktree-sidebar-foreground/60">
        <span>Workspaces</span>
        <span>{WORKSPACES.length}</span>
      </div>
      {WORKSPACES.map((name) => (
        <div
          key={name}
          className="my-0.5 flex items-center justify-between gap-3 rounded-md bg-worktree-sidebar-accent px-2 py-1.5 text-xs"
        >
          <span className="truncate">{name}</span>
          <span className="shrink-0 text-worktree-sidebar-foreground/50">claude</span>
        </div>
      ))}
    </div>
  )
}

function TopBandFrame(): React.JSX.Element {
  const layout = useAppChromeLayout()
  return (
    <div
      className="w-full bg-worktree-sidebar text-worktree-sidebar-foreground"
      style={{ ['--top-sidebar-height' as string]: '320px' }}
    >
      <AppShellLeftColumn
        layout={layout}
        placement="top"
        titlebarLeftControls={<div />}
        rail={<AppRail listVisible orientation="horizontal" style={layout.leftSidebarStyle} />}
        list={
          <SidebarTopBand
            projectsFirst={false}
            nav={<SidebarNav />}
            bots={
              <SidebarBotsSplit fillHeight>
                <SidebarBotsSection onOpenBot={() => {}} />
              </SidebarBotsSplit>
            }
            projects={
              <>
                <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
                <SidebarProjectsListSlot botsShown>
                  <ProjectsStandIn />
                </SidebarProjectsListSlot>
              </>
            }
            footer={
              <SidebarFooter
                workspaceBoardAvailable={false}
                workspaceBoardOpen={false}
                workspaceBoardDragPreviewOpen={false}
                onWorkspaceBoardToggle={() => {}}
              />
            }
          />
        }
      />
    </div>
  )
}

function topBandAt(width: number) {
  return defineFixture({
    width,
    store: {
      settings: {
        ...getDefaultSettings('/home/me'),
        experimentalAppRail: true,
        botsEnabled: true,
        showTasksButton: true
      },
      activeView: 'terminal',
      activeWorktreeId: 'repo-1::/sidebar-top',
      activeWorkspaceKey: worktreeWorkspaceKey('repo-1::/sidebar-top'),
      sidebarOpen: true,
      folderWorkspaces: BOTS.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`
        })
      ),
      activeWorkspaceExecutionHostId: 'local'
    },
    setup: () => stubBots(BOTS),
    render: () => (
      <ConfirmationDialogProvider>
        <TopBandFrame />
      </ConfirmationDialogProvider>
    )
  })
}

export const wide1600 = topBandAt(1600)
export const medium1280 = topBandAt(1280)
export const narrow1024 = topBandAt(1024)
