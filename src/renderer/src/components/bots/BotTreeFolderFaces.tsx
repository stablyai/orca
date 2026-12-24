import { useSyncExternalStore } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotAvatar, BotAvatarTile } from './avatars/BotAvatar'
import { peekBotUploadSrc, subscribeToBotUploadLoads } from './avatars/bot-avatar-upload-cache'
import { botHostDownText } from './BotRowActivityLine'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'
import type { BotSidebarTree } from './use-bot-sidebar-tree'

const pictureClass = 'size-5 rounded-full text-3xs'

function CachedRemotePicture({ bot, version }: { bot: Bot; version: string }) {
  const read = () => peekBotUploadSrc(bot, version) ?? null
  const src = useSyncExternalStore(subscribeToBotUploadLoads, read, read)
  return <BotAvatarTile src={src} fallback={botFallback(bot)} className={pictureClass} />
}

function FolderFacePicture({ bot }: { bot: Bot }) {
  const avatar = parseBotAvatar(bot.avatar)
  return bot.hostId !== LOCAL_EXECUTION_HOST_ID && avatar?.kind === 'upload' ? (
    <CachedRemotePicture bot={bot} version={avatar.version} />
  ) : (
    <BotAvatar bot={bot} className={pictureClass} />
  )
}

export function BotTreeFolderFaces({
  members,
  tree
}: {
  members: readonly Entry[]
  tree: BotSidebarTree
}) {
  const t = useTranslate()
  const bots = members.filter((entry) => entry.kind === 'bot')
  const active = bots.find(({ id }) => id === tree.activeEntryId)
  const faces = active
    ? [active, ...bots.filter(({ id }) => id !== active.id).slice(0, 2)]
    : bots.slice(0, 3)
  if (!faces.length) {
    return null
  }
  return (
    <div className="flex shrink-0 gap-0.5">
      {faces.map(({ id, bot }, index) => {
        const fact = tree.factById.get(id)
        const hostDown = fact?.hostDown
        const signal = fact && !hostDown && botPreviewSignal(fact)
        const label = t('bots.appearance.revealBot', 'Reveal {{name}} in sidebar', {
          name: bot.name
        })
        const status = hostDown
          ? botHostDownText(t, hostDown)
          : signal === 'attention'
            ? t('sidebar.cardSlot.needsYou', 'Needs you')
            : signal === 'unread'
              ? t('bots.chats.unread', 'Unread')
              : signal === 'working'
                ? t('sidebar.cardSlot.working', 'Working')
                : bot.paused
                  ? t('bots.row.paused', 'Paused')
                  : undefined
        return (
          <Tooltip key={id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  'relative grid size-5 shrink-0 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring',
                  index === 1 && '@max-[10rem]/bot-tree-folder:hidden',
                  index === 2 && '@max-[13rem]/bot-tree-folder:hidden'
                )}
                data-bot-folder-shortcut={id}
                aria-label={label}
                aria-description={status}
                aria-current={id === tree.activeEntryId || undefined}
                onPointerDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  tree.revealEntry(id)
                }}
              >
                <span aria-hidden className={cn('flex rounded-full', hostDown && 'opacity-60')}>
                  <FolderFacePicture bot={bot} />
                </span>
                {signal && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute -end-0.5 -bottom-0.5 size-2 rounded-full border border-worktree-sidebar"
                    data-bot-tree-face-signal={signal}
                  />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {label}
              {status && <span className="block">{status}</span>}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
