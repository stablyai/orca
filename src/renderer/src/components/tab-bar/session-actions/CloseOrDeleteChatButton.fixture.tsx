import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { CloseOrDeleteChatButton } from './CloseOrDeleteChatButton'

export const asking = defineFixture({
  width: 640,
  store: {
    unifiedTabsByWorktree: {
      'wt-1': [
        {
          id: 'tab-1',
          entityId: 'chat-1',
          groupId: 'group-1',
          worktreeId: 'wt-1',
          contentType: 'agent-session',
          executionHostId: 'local',
          label: 'Fix the login test',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  },
  render: () => (
    <div className="h-[280px] bg-background">
      <ConfirmationDialogProvider>
        <CloseOrDeleteChatButton
          tabTitle="Fix the login test"
          isActive
          isPinned={false}
          onClose={() => {}}
          chat={{ worktreeId: 'wt-1', unifiedTabId: 'tab-1', sessionId: 'chat-1' }}
        />
      </ConfirmationDialogProvider>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-tab-close-button]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
