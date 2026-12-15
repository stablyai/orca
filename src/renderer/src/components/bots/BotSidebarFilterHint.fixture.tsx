import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'

const paused = {
  ...fixtureCos,
  id: 'editor',
  folder: 'editor',
  folderWorkspaceId: 'fw-editor',
  chatSessionId: 'chat-editor',
  name: 'Release editor',
  avatar: mascotAvatar('M1'),
  paused: true
}

export const filteredOut = defineFixture({
  width: 300,
  store: {
    botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, hidePausedBots: true },
    folderWorkspaces: [
      makeFolderWorkspace({
        id: paused.folderWorkspaceId,
        projectGroupId: 'bots',
        name: paused.name,
        folderPath: '/home/me/.orca/bots/editor'
      })
    ]
  },
  setup: () => stubBots([paused]),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col bg-worktree-sidebar pb-2 text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const pausedTabWindow = defineFixture({
  ...filteredOut,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex h-24 flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
        <SidebarBotsSection
          windowScoped
          tabScoped
          scopedClaims={[
            {
              kind: 'bot',
              hostId: paused.hostId,
              botId: paused.id,
              homeWorkspaceKey: `folder:${paused.folderWorkspaceId}`
            }
          ]}
          onOpenBot={() => {}}
        />
      </div>
    </ConfirmationDialogProvider>
  )
})
