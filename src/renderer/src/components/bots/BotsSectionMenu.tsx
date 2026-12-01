// The Bots section's menu, the same from the first-bot card's ⋯ and a right-click on the card or the
// section header: Hide this card (while the card shows), Turn off bots, Bot settings….
import type React from 'react'
import { Ellipsis, EyeOff, Power, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { cn } from '@/lib/class-names'
import { hasBotsSettingsPage } from '@/components/settings/navigation/settings-navigation-bots-sections'
import { hideBotsOnboardingCard, openBotsSettings, turnOffBots } from './bots-section-switch'

type MenuKind = 'dropdown' | 'context'

function BotsSectionMenuItems({
  kind,
  showHideCard
}: {
  kind: MenuKind
  showHideCard: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  // A group room kept after its last bot still shows, so it counts as something to hide.
  const botCount = useBots().length
  const groupCount = useBotGroups().length
  const hasEntries = botCount > 0 || groupCount > 0
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  // Turning off needs Settings › Bots to turn back on, so both go where that page is missing.
  const canSwitch = hasBotsSettingsPage()
  return (
    <>
      {showHideCard ? (
        <Item onSelect={() => void hideBotsOnboardingCard()}>
          <EyeOff className="size-3.5" />
          {t('bots.sectionMenu.hideCard', 'Hide this card')}
        </Item>
      ) : null}
      {canSwitch ? (
        <>
          <Item onSelect={() => void turnOffBots(confirm, hasEntries)}>
            <Power className="size-3.5" />
            {t('bots.sectionMenu.turnOff', 'Turn off bots')}
          </Item>
          <Separator />
          <Item onSelect={openBotsSettings}>
            <Settings className="size-3.5" />
            {t('bots.sectionMenu.settings', 'Bot settings…')}
          </Item>
        </>
      ) : null}
    </>
  )
}

/** Right-click on the child opens the section menu; a child's own context menu still wins. */
export function BotsSectionContextMenu({
  showHideCard,
  children
}: {
  showHideCard: boolean
  children: React.ReactElement
}): React.JSX.Element {
  if (!showHideCard && !hasBotsSettingsPage()) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <BotsSectionMenuItems kind="context" showHideCard={showHideCard} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** The first-bot card's ⋯, shown on hover, focus or while open; the card carries `group/bots-card`. */
export function BotsCardMoreButton({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      {/* Shown on hover, focus or while open. */}
      <span
        className={cn(
          'opacity-0 group-hover/bots-card:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100',
          className
        )}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted-disclosure"
            size="icon-xs"
            aria-label={t('bots.sectionMenu.cardActions', 'Bots options')}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
      </span>
      <DropdownMenuContent align="end" className="w-44">
        <BotsSectionMenuItems kind="dropdown" showHideCard />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
