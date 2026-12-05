import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ToggleTabGroupMaximizeMenuItem } from './ToggleTabGroupMaximizeMenuItem'

const WT = 'preview-repo::/preview/repo/feature'

const store = {
  groupsByWorktree: {
    [WT]: [
      { id: 'left', worktreeId: WT, activeTabId: null, tabOrder: [] },
      { id: 'right', worktreeId: WT, activeTabId: null, tabOrder: [] }
    ]
  },
  layoutByWorktree: {
    [WT]: {
      type: 'split' as const,
      direction: 'horizontal' as const,
      first: { type: 'leaf' as const, groupId: 'left' },
      second: { type: 'leaf' as const, groupId: 'right' }
    }
  },
  activeGroupIdByWorktree: { [WT]: 'left' }
}

function MaximizeMenu(): React.JSX.Element {
  return (
    <div className="relative h-[120px] w-[240px] bg-background">
      <DropdownMenu modal={false} open>
        <DropdownMenuTrigger asChild>
          <button>Pane actions</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <ToggleTabGroupMaximizeMenuItem menuKind="dropdown" worktreeId={WT} groupId="left" />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export const splitGroup = defineFixture({
  width: 320,
  store,
  render: () => <MaximizeMenu />
})

export const maximizedGroup = defineFixture({
  width: 320,
  store,
  setup: () => useAppStore.getState().toggleTabGroupMaximize(WT, 'left'),
  render: () => <MaximizeMenu />
})
