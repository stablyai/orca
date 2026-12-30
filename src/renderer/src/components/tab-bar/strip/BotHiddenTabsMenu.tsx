// Compact collapsible "Hidden (N)" button & popover in a bot workspace's top tab bar so parked
// tabs (including pinned ones) stay out of the main strip while remaining one click away.
import type React from 'react'
import { ChevronDown, Eye, EyeOff, MessageSquare, Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotHiddenTabEntry } from '../model/bot-hidden-tabs'

export function BotHiddenTabsMenu({
  hiddenTabs,
  activeTabId,
  onActivate,
  onUnhide
}: {
  hiddenTabs: readonly BotHiddenTabEntry[]
  activeTabId: string | null
  onActivate: (tabId: string) => void
  onUnhide: (chatId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (hiddenTabs.length === 0) {
    return null
  }
  const activeHidden = hiddenTabs.some((entry) => entry.item.id === activeTabId)
  const label = t('bots.chats.hiddenCount', 'Hidden ({{count}})', { count: hiddenTabs.length })
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="strip-pill"
          size="strip-pill"
          data-tab-bar-hidden-toggle=""
          data-active={activeHidden ? 'true' : undefined}
          aria-label={label}
          className="my-auto ml-1 shrink-0"
        >
          {activeHidden ? (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground" />
          ) : (
            <EyeOff className="size-3 shrink-0" />
          )}
          <span>{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>
          {t('bots.chats.hiddenTabsHeading', 'Hidden tabs (auto-resurface on activity)')}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {hiddenTabs.map((entry) => {
          const isCurrent = entry.item.id === activeTabId
          const title = entry.title || t('bots.chats.untitled', 'New chat')
          return (
            <DropdownMenuItem
              key={entry.item.id}
              data-tab-bar-hidden-item={entry.chatId}
              onSelect={() => onActivate(entry.item.id)}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {entry.isPinned ? (
                  <Pin className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <MessageSquare className="size-3 shrink-0 text-muted-foreground" />
                )}
                <span className={cn('min-w-0 flex-1 truncate', isCurrent && 'font-semibold')}>
                  {title}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('bots.chats.unhide', 'Unhide')}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onUnhide(entry.chatId)
                      }}
                    >
                      <Eye className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={4}>
                    {t('bots.chats.unhide', 'Unhide')}
                  </TooltipContent>
                </Tooltip>
              </div>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
