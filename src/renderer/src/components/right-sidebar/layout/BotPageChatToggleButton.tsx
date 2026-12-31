import React from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'
import type { BotPagePaneVisibility } from '#shared/bots/layout/bot-page-layout'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'

export function BotPageChatToggleButton({
  visibility,
  activeTabIsPlugin,
  onToggle
}: {
  visibility: BotPagePaneVisibility
  activeTabIsPlugin: boolean
  onToggle: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const shortcutLabel = useOptionalShortcutLabel('botPage.chatPane.toggle')
  if (!visibility.canToggleChatPane) {
    return null
  }
  if (visibility.isSidePaneMaximized) {
    const restoreLabel = visibility.isPluginTabMaximized
      ? t('bots.layout.restoreSplitLayout', 'Restore split view')
      : t('bots.layout.showChatPane', 'Show chat pane')
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="mr-0.5 flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-pill-bg px-2 text-xs font-medium text-tab-active-foreground transition-colors hover:bg-pill-hover-bg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={onToggle}
            {...keepPaneFocusPressProps}
            aria-label={restoreLabel}
            aria-pressed
            data-bot-page-chat-toggle="show"
          >
            <Minimize2 size={13} aria-hidden="true" />
            <span>{t('bots.layout.showChat', 'Show chat')}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {withShortcutHint(restoreLabel, shortcutLabel)}
        </TooltipContent>
      </Tooltip>
    )
  }
  const hideLabel = activeTabIsPlugin
    ? t('bots.layout.maximizePluginTab', 'Maximize plugin tab')
    : t('bots.layout.hideChatPane', 'Hide chat pane')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="sidebar-toggle"
          onClick={onToggle}
          {...keepPaneFocusPressProps}
          aria-label={hideLabel}
          aria-pressed={false}
          data-bot-page-chat-toggle="hide"
        >
          <Maximize2 size={14} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {withShortcutHint(hideLabel, shortcutLabel)}
      </TooltipContent>
    </Tooltip>
  )
}
