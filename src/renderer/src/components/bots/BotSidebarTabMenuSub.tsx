import React, { createContext, useContext } from 'react'
import { Check, Plus, Tags } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  BOT_SIDEBAR_TAB_MAX_COUNT,
  BOT_SIDEBAR_TAB_MAX_MEMBERS,
  setBotSidebarTabMembership
} from '../../../../shared/bots/bot-sidebar-tabs'

type BotSidebarTabActions = {
  openNewTabForEntry: (entryKey: string) => void
}

const BotSidebarTabActionsContext = createContext<BotSidebarTabActions | null>(null)

export function BotSidebarTabActionsProvider({
  value,
  children
}: {
  value: BotSidebarTabActions | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <BotSidebarTabActionsContext.Provider value={value}>
      {children}
    </BotSidebarTabActionsContext.Provider>
  )
}

/** Mounted only while a bot/group context menu is open, so closed rows never subscribe to tabs. */
export function BotSidebarTabMenuSub({ entryKey }: { entryKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const actions = useContext(BotSidebarTabActionsContext)
  const tabs = useAppStoreKey('botSidebarTabs', (botSidebarTabs) => botSidebarTabs.tabs)
  const setBotSidebarTabs = appStoreActions.setBotSidebarTabs
  // Sidebars without tab support (popped-out / tab-scoped windows) pass null actions.
  if (!actions) {
    return null
  }
  const atLimit = tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Tags className="size-3.5" />
        {t('bots.tabs.menu', 'Tabs')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">
        {tabs.length > 0 ? (
          <div className="max-h-[min(18rem,calc(var(--radix-context-menu-content-available-height)-3.5rem))] overflow-x-hidden overflow-y-auto scrollbar-sleek">
            {tabs.map((tab) => {
              const included = tab.entryKeys.includes(entryKey)
              const isFull = !included && tab.entryKeys.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS
              return (
                <ContextMenuItem
                  key={tab.id}
                  role="menuitemcheckbox"
                  aria-checked={included}
                  disabled={isFull}
                  onSelect={(event) => {
                    // Keep the submenu open so assigning one bot to multiple tabs takes one pass.
                    event.preventDefault()
                    if (isFull) {
                      return
                    }
                    setBotSidebarTabs((current) =>
                      setBotSidebarTabMembership(current, tab.id, entryKey, !included)
                    )
                  }}
                >
                  <Check className={cn('size-3.5 shrink-0', !included && 'opacity-0')} />
                  <span className="min-w-0 flex-1 truncate">{tab.name}</span>
                  {isFull ? (
                    <span className="shrink-0 text-3xs text-muted-foreground">
                      {t('bots.tabs.fullBadge', 'Full')}
                    </span>
                  ) : null}
                </ContextMenuItem>
              )
            })}
          </div>
        ) : null}
        {tabs.length > 0 ? <ContextMenuSeparator /> : null}
        <ContextMenuItem disabled={atLimit} onSelect={() => actions.openNewTabForEntry(entryKey)}>
          <Plus className="size-3.5" />
          {t('bots.tabs.newTabMenu', 'New tab…')}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
