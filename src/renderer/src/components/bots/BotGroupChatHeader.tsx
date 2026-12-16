import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { NativeChatSurfaceFindBar } from '../native-chat/NativeChatSurface'
import type { NativeChatSurfaceState } from '../native-chat/use-native-chat-surface'
import { NativeChatJumpTarget } from '../native-chat/viewport/scroll/NativeChatJumpTarget'
import { BotGroupFaces } from './BotGroupFaces'
import { useBotGroupMembers } from './use-bot-group-members'

export function BotGroupChatHeader({
  group,
  title,
  surface,
  isVisible
}: {
  group?: BotGroup
  title?: string
  surface: NativeChatSurfaceState
  isVisible: boolean
}): React.JSX.Element {
  const members = useBotGroupMembers(group ?? null)
  const searching = Boolean(surface.find?.isOpen)
  return (
    <header
      data-bot-group-header=""
      className={cn(
        '@container/bot-chat-header relative flex shrink-0 items-center gap-1.5',
        searching
          ? 'min-h-10 justify-end px-2 py-0.5 [&>[data-native-chat-find-bar]]:static [&>[data-native-chat-find-bar]]:max-w-[calc(100%-var(--spacing)*9)] [&>[data-native-chat-find-bar]]:shadow-none'
          : 'h-10 before:min-w-10 before:flex-1 after:min-w-2 after:flex-1 [@container(height<15rem)]:h-8'
      )}
    >
      <NativeChatJumpTarget searching={searching} />
      {searching ? (
        <NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />
      ) : (
        <>
          {members.length ? (
            <BotGroupFaces
              faces={botGroupFaces(members, botRefKey)}
              slot={24}
              className="size-pane-card-header"
            />
          ) : null}
          <h2
            className="truncate text-[length:min(var(--text-sm),var(--chat-ui-size))] font-medium text-chat-foreground @max-[20rem]/bot-chat-header:text-xs"
            title={title}
          >
            {title}
          </h2>
        </>
      )}
    </header>
  )
}

export function BotGroupEarlierMessages({
  load
}: {
  load: () => Promise<void> | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const [loading, setLoading] = useState(false)
  return (
    <div
      data-native-chat-older-history=""
      className="absolute inset-x-0 top-0 flex h-10 items-center justify-center"
    >
      <Button
        variant="ghost"
        size="xs"
        className="relative"
        disabled={loading}
        aria-busy={loading}
        onClick={() => {
          const page = load()
          if (page) {
            setLoading(true)
            void page.finally(() => setLoading(false))
          }
        }}
      >
        <span className={cn(loading && 'opacity-0 transition-opacity delay-200 duration-0')}>
          {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
        </span>
        {loading ? (
          <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
            <LoadingSpinner className="size-3.5" />
          </span>
        ) : null}
      </Button>
    </div>
  )
}
