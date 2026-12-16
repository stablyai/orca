import { Files, Pin, PinOff, Volume2, VolumeX, X } from 'lucide-react'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  CloseMultipleSubmenu,
  type CloseMultipleSubmenuProps
} from '../pane-actions/CloseMultipleSubmenu'
import { TAB_CONTEXT_MENU_CLASS } from '../pane-actions/tab-context-menu-classes'
import { TabWorkspaceLayoutMenuSection } from '../pane-actions/TabWorkspaceLayoutMenuSection'
import { BrowserTabOpenExternallyItem } from './browser-tab-open-externally-item'

export function BrowserTabContextMenu({
  tab,
  unifiedTabId,
  groupId,
  isPinned,
  showAudioControl,
  audioMuted,
  toggleAudioMutedLabel,
  onToggleAudioMuted,
  onDuplicate,
  onTogglePin,
  onClose,
  onOpenExternally,
  ...closeMultiple
}: CloseMultipleSubmenuProps & {
  tab: BrowserWorkspace
  unifiedTabId: string
  groupId: string
  isPinned: boolean
  showAudioControl: boolean
  audioMuted: boolean
  toggleAudioMutedLabel: string
  onToggleAudioMuted: () => void
  onDuplicate?: () => void
  onTogglePin: () => void
  onClose: () => void
  onOpenExternally: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuContent animation="none" className={cn(TAB_CONTEXT_MENU_CLASS, 'min-w-[13rem]')}>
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
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onClose}>
        <X className="size-3.5" />
        {t('auto.components.tab.bar.BrowserTab.1611a1324b', 'Close')}
      </ContextMenuItem>
      <CloseMultipleSubmenu {...closeMultiple} />
    </ContextMenuContent>
  )
}
