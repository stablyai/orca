import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SortableTabContextMenu } from './SortableTabContextMenu'

const noop = (): void => {}

function makeMenuFixture(color: string | null) {
  return defineFixture({
    width: 320,
    render: () => (
      <div className="relative h-[380px] overflow-hidden bg-background">
        <FixtureCodeBackdrop />
        <ConfirmationDialogProvider>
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
            />
          </ContextMenu>
        </ConfirmationDialogProvider>
      </div>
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
