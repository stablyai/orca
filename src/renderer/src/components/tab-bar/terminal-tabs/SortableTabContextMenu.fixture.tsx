import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import type { NativeChatTabSession } from '../session-actions/tab-session-history-switch'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { SortableTabContextMenu } from './SortableTabContextMenu'

const noop = (): void => {}

const chatStore: ComponentFixture['store'] = {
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
}

function makeMenuFixture(color: string | null, nativeChat?: NativeChatTabSession) {
  return defineFixture({
    width: 320,
    store: nativeChat ? chatStore : undefined,
    render: () => (
      <ConfirmationDialogProvider>
        <div className="relative h-[380px] overflow-hidden bg-background">
          <FixtureCodeBackdrop />
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button type="button" data-menu-trigger="">
                Tab
              </button>
            </ContextMenuTrigger>
            <SortableTabContextMenu
              open
              tab={{ id: 'tab-1', worktreeId: 'wt-1', color }}
              unifiedTabId="tab-1"
              groupId="group-1"
              isActive
              tabCount={3}
              hasTabsToRight
              hasTabsToLeft={false}
              isPinned={false}
              onActivate={noop}
              onClose={noop}
              onCloseOthers={noop}
              onCloseToRight={noop}
              onCloseToLeft={noop}
              onRenameOpen={noop}
              onSetTabColor={noop}
              onTogglePin={noop}
              nativeChat={nativeChat}
              canDeleteChat
            />
          </ContextMenu>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      const trigger = frame.querySelector<HTMLButtonElement>('[data-menu-trigger]')
      trigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 16, clientY: 8 })
      )
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
}

export const open = makeMenuFixture(null)
export const openWithSelectedEndColor = makeMenuFixture('#14b8a6')
export const openOnChat = makeMenuFixture(null, { sessionId: 'chat-1', agent: 'claude' })
