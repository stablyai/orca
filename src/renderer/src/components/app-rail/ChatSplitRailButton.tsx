import React from 'react'
import { LayoutGrid } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useChatSplitStore } from '@/components/cross-project-chat-split/chat-split-state'
import { navigateFromRail } from './app-rail-navigation'
import {
  closeChatSplitWorkbench,
  openChatSplitWorkbench
} from '@/components/cross-project-chat-split/chat-split-activation'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'

export function ChatSplitRailButton({ tabStop }: { tabStop: boolean }): React.JSX.Element {
  const t = useTranslate()
  const splitEnabled = useChatSplitStore((state) => state.snapshot.enabled)
  const terminalView = useAppStore((state) => state.activeView === 'terminal')
  const enabled = splitEnabled && terminalView
  const label = t('chatSplit.open', 'Multi-project workbench')
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId="chatSplitWorkbench"
        icon={
          <LayoutGrid
            size={APP_RAIL_ICON_SIZE}
            strokeWidth={APP_RAIL_ICON_STROKE_WIDTH}
            aria-hidden
          />
        }
        label={label}
        pressed={enabled}
        tabStop={tabStop}
        onClick={() => navigateFromRail(enabled ? closeChatSplitWorkbench : openChatSplitWorkbench)}
      />
    </RailItem>
  )
}
