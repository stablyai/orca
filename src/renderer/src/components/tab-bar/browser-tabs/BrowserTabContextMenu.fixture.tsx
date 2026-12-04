import { useEffect, useRef } from 'react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserTabContextMenu } from './BrowserTabContextMenu'

const noop = (): void => {}

const tab: BrowserWorkspace = {
  id: 'browser-ws-1',
  worktreeId: 'wt-main',
  activePageId: 'browser-page-1',
  pageIds: ['browser-page-1'],
  url: 'https://github.com/stablyai/orca',
  title: 'stablyai/orca',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 0
}

function MenuFixture({ floatingTab, blankUrl }: { floatingTab?: boolean; blankUrl?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    trigger.current?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 16, clientY: 8 })
    )
  }, [])
  return (
    <div className="relative h-[460px] overflow-hidden bg-background">
      <FixtureCodeBackdrop />
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button ref={trigger}>Browser tab</button>
        </ContextMenuTrigger>
        <BrowserTabContextMenu
          tab={
            floatingTab
              ? { ...tab, worktreeId: FLOATING_TERMINAL_WORKTREE_ID }
              : blankUrl
                ? { ...tab, url: 'about:blank' }
                : tab
          }
          unifiedTabId="unified-1"
          groupId="group-1"
          isPinned={false}
          tabCount={3}
          showAudioControl={false}
          audioMuted={false}
          toggleAudioMutedLabel=""
          onToggleAudioMuted={noop}
          onDuplicate={noop}
          onTogglePin={noop}
          onClose={noop}
          onCloseOthers={noop}
          onOpenExternally={noop}
        />
      </ContextMenu>
    </div>
  )
}

export const mainWorkspaceTab = defineFixture({
  width: 360,
  store: {
    settings: { ...getDefaultSettings('/home/fixture'), floatingTerminalEnabled: true }
  },
  render: () => <MenuFixture />
})

export const floatingWorkspaceTab = defineFixture({
  width: 360,
  store: {
    settings: { ...getDefaultSettings('/home/fixture'), floatingTerminalEnabled: true }
  },
  render: () => <MenuFixture floatingTab />
})

export const floatingWorkspaceDisabled = defineFixture({
  width: 360,
  render: () => <MenuFixture />
})

export const unreachablePageTab = defineFixture({
  width: 360,
  store: { settings: { ...getDefaultSettings('/home/fixture'), floatingTerminalEnabled: true } },
  render: () => <MenuFixture blankUrl />
})
