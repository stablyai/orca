import React from 'react'
import { ChevronRight, Star, StarOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { botSidebarFavorites } from '../../../../shared/bots/bot-sidebar-view'

function useFavorite(entryKey: string): boolean {
  return useAppStore((s) => botSidebarFavorites(s.botSidebarView).has(entryKey))
}

export function BotFavoriteMark({ entryKey }: { entryKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  return useFavorite(entryKey) ? (
    <Star
      className="size-3 shrink-0 fill-current text-muted-foreground"
      role="img"
      aria-label={t('bots.favorites.mark', 'Favorite')}
    />
  ) : null
}

export function BotFavoriteMenuItem({ entryKey }: { entryKey: string }): React.JSX.Element {
  const t = useTranslate()
  const favorite = useFavorite(entryKey)
  const Icon = favorite ? StarOff : Star
  const toggle = (): void => {
    const { favoriteKeys = [] } = useAppStore.getState().botSidebarView
    const next = favoriteKeys.includes(entryKey)
      ? favoriteKeys.filter((key) => key !== entryKey)
      : [...favoriteKeys, entryKey]
    appStoreActions.setBotSidebarView({
      favoriteKeys: next,
      ...(next.length === 0 && { favoritesOnly: false })
    })
  }
  return (
    <ContextMenuItem onSelect={toggle}>
      <Icon className="size-3.5" />
      {favorite
        ? t('bots.favorites.remove', 'Remove from favorites')
        : t('bots.favorites.add', 'Add to favorites')}
    </ContextMenuItem>
  )
}

export function BotFavoritesButton(): React.JSX.Element {
  const t = useTranslate()
  const only = useAppStore((s) => s.botSidebarView.favoritesOnly ?? false)
  const hasFavorites = useAppStore((s) => !!s.botSidebarView.favoriteKeys?.length)
  const label = only
    ? t('bots.favorites.all', 'Show all bots')
    : t('bots.favorites.only', 'Show favorites only')
  const hint = t('bots.favorites.hint', 'Right-click a bot or group to add it to favorites.')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          aria-label={label}
          aria-pressed={only}
          onClick={() => {
            if (!hasFavorites && !only) {
              toast.info(hint)
              return
            }
            appStoreActions.setBotSidebarView({ favoritesOnly: !only })
          }}
        >
          <Star className="size-3.5" fill={only ? 'currentColor' : 'none'} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {hasFavorites ? label : hint}
      </TooltipContent>
    </Tooltip>
  )
}

export function BotFavoritesAttention({
  total,
  onShow
}: {
  total: number
  onShow: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost-muted-inset"
      size="toolbar"
      className="mx-2 shrink-0 justify-between"
      onClick={onShow}
    >
      <span className="truncate">
        {t('bots.favorites.attention', 'Needs you · {{total}} hidden', { total })}
      </span>
      <ChevronRight className="size-3.5" />
    </Button>
  )
}
