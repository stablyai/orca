import { CopyX, Files, Pin, PinOff, Volume2, VolumeX, X } from 'lucide-react'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { CopyTabIdMenuItem } from '../pane-actions/CopyTabIdMenuItem'
import { resolveBrowserTabReferencePageId } from '../pane-actions/tab-reference'
import { TabWorkspaceLayoutMenuSection } from '../pane-actions/TabWorkspaceLayoutMenuSection'
import { ToggleTabGroupMaximizeMenuItem } from '../pane-actions/ToggleTabGroupMaximizeMenuItem'
import { BrowserTabOpenExternallyItem } from './browser-tab-open-externally-item'

// Rendered inside the menu content so its store subscription lasts only while the menu is open.
function CopyBrowserTabIdItem({
  tab,
  unifiedTabId
}: {
  tab: BrowserWorkspace
  unifiedTabId: string
}): React.JSX.Element {
  const browserPageId = useAppStoreFields(
    ['browserPagesByWorkspace', 'remoteBrowserPageHandlesByPageId'],
    (s) =>
      resolveBrowserTabReferencePageId(
        tab,
        s.browserPagesByWorkspace,
        s.remoteBrowserPageHandlesByPageId
      )
  )
  return (
    <CopyTabIdMenuItem
      menuKind="context"
      reference={{ unifiedTabId, kind: 'browser', browserPageId }}
    />
  )
}

export function BrowserTabContextMenu({
  tab,
  unifiedTabId,
  groupId,
  isPinned,
  tabCount,
  showAudioControl,
  audioMuted,
  toggleAudioMutedLabel,
  onToggleAudioMuted,
  onDuplicate,
  onTogglePin,
  onClose,
  onCloseOthers,
  onOpenExternally
}: {
  tab: BrowserWorkspace
  unifiedTabId: string
  groupId: string
  isPinned: boolean
  tabCount: number
  showAudioControl: boolean
  audioMuted: boolean
  toggleAudioMutedLabel: string
  onToggleAudioMuted: () => void
  onDuplicate?: () => void
  onTogglePin: () => void
  onClose: () => void
  onCloseOthers: () => void
  onOpenExternally: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuContent
      animation="none"
      className="min-w-[13rem] max-w-[calc(100vw-1rem)] whitespace-nowrap"
    >
      <TabWorkspaceLayoutMenuSection
        unifiedTabId={unifiedTabId}
        groupId={groupId}
        moveToSplitLabel={t('components.tab.bar.BrowserTab.moveToSplit', 'Move to split')}
      />
      <ContextMenuItem onSelect={onTogglePin}>
        {isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        {isPinned
          ? t('auto.components.tab.bar.BrowserTab.c5aaee8c39', 'Unpin')
          : t('auto.components.tab.bar.BrowserTab.911542656f', 'Pin')}
      </ContextMenuItem>
      {showAudioControl ? (
        <ContextMenuItem onSelect={onToggleAudioMuted}>
          {audioMuted ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
          {toggleAudioMutedLabel}
        </ContextMenuItem>
      ) : null}
      {onDuplicate ? (
        <ContextMenuItem onSelect={onDuplicate}>
          <Files className="size-3.5" />
          {t('auto.components.tab.bar.BrowserTab.5d6e89891f', 'Duplicate')}
        </ContextMenuItem>
      ) : null}
      <BrowserTabOpenExternallyItem tab={tab} onOpen={onOpenExternally} />
      <CopyBrowserTabIdItem tab={tab} unifiedTabId={unifiedTabId} />
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onClose}>
        <X className="size-3.5" />
        {t('auto.components.tab.bar.BrowserTab.1611a1324b', 'Close')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={onCloseOthers} disabled={tabCount <= 1}>
        <CopyX className="size-3.5" />
        {t('components.tab.bar.BrowserTab.closeOthers', 'Close others')}
      </ContextMenuItem>
      <ToggleTabGroupMaximizeMenuItem
        menuKind="context"
        worktreeId={tab.worktreeId}
        groupId={groupId}
      />
    </ContextMenuContent>
  )
}
