import { useRef } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings, getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import { usePersistedUIWriter } from '@/app-shell/storage/use-persisted-ui-writer'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { useAppStore } from '@/store'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import Sidebar from './index'

function SidebarFrame(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  usePersistedUIWriter()
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[520px] bg-background text-foreground">
        <Sidebar
          worktreeScrollOffsetRef={scrollOffsetRef}
          worktreeScrollAnchorRef={scrollAnchorRef}
        />
        <div className="min-w-0 flex-1 border-l p-6 text-sm">
          <p>Select text beside the sidebar without changing its width.</p>
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

function sidebarFixture(sidebarWidthLocked: boolean) {
  return defineFixture({
    width: 760,
    store: {
      settings: {
        ...getDefaultSettings('/fixture'),
        botsEnabled: false,
        workspaceBoardAvailable: false
      },
      startupWorktreeRefreshCompleted: true
    },
    setup: () =>
      useAppStore.getState().hydratePersistedUI({ ...getDefaultUIState(), sidebarWidthLocked }),
    render: () => <SidebarFrame />
  })
}

export const workspaceOptions = sidebarFixture(false)
export const locked = sidebarFixture(true)
