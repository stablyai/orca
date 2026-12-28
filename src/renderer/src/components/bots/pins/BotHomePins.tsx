import { useState } from 'react'
import { FileText, MessageSquare, PinOff, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import { isBotHome } from '#shared/bots/workspaces/bot-homes'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { openRoutedBotItemFile } from '../items/opening/bot-item-file-open'
import type { Bot } from '#shared/bot-types'
import { BotPanelSection } from '../panel/BotPanelSection'
import { useBotPanelFold } from '@/lib/bots/panel/use-bot-panel-fold'
import { openBotChatTab } from '../chats/bot-session-open'
import { pinId, savePin, useHomePins, useHomePinsKey, type HomePin } from './home-pins'

type Props = { bot: Bot; offline: boolean }

function pinLabel(pin: HomePin): string {
  if (!('path' in pin)) {
    return pin.title
  }
  const name = getRuntimePathBasename(pin.path)
  return [name, pin.line, pin.column].filter(Boolean).join(':')
}

function PinList({ bot, storageKey, offline }: Props & { storageKey: string }) {
  const t = useTranslate()
  const pins = useHomePins(storageKey)
  const fold = useBotPanelFold(storageKey, 'pins')
  const [search, setSearch] = useState<string | null>(null)
  const needle = search?.trim().toLowerCase()
  if (!pins || pins.length === 0) {
    return null
  }
  const matches = pins.filter(
    (pin) =>
      !needle ||
      pinLabel(pin).toLowerCase().includes(needle) ||
      ('path' in pin && pin.path.toLowerCase().includes(needle))
  )
  const searchLabel = t('bots.homePins.search', 'Search pins')
  async function open(pin: HomePin): Promise<void> {
    function unavailable(): void {
      toast.error(
        t('bots.homePins.unavailable', 'Could not open this pin. Check the source and your access.')
      )
    }
    const onRouted = (ok: boolean): void => {
      if (!ok) {
        unavailable()
      }
    }
    try {
      if ('path' in pin) {
        // A deliberate click on a saved chat link uses the same file opener as the original link.
        const target = { kind: 'file', ...pin, confined: false } as const
        if (routeBotOpen(bot, target, onRouted)) {
          return
        }
        const home = selectFolderWorkspaces(useAppStore.getState()).find(
          (folder) => !folder.connectionId && isBotHome(folder, bot)
        )
        if (!home) {
          return unavailable()
        }
        openRoutedBotItemFile(bot, target, home.folderPath)
        return
      }
      if (
        routeBotOpen(
          bot,
          { kind: 'chat', sessionId: pin.sessionId, itemId: pin.messageId },
          onRouted
        )
      ) {
        return
      }
      if (await openBotChatTab(bot, pin.sessionId)) {
        targetBotLinkItem(pin.sessionId, pin.messageId)
        return
      }
    } catch {
      // The pin stays available for retry after reconnecting.
    }
    unavailable()
  }
  return (
    <BotPanelSection
      title={t('bots.homePins.heading', 'Pinned')}
      fold={fold}
      summary={fold.open ? undefined : pins.length}
      live={
        <Button
          variant="ghost-inset"
          size="icon-xs"
          aria-label={searchLabel}
          title={searchLabel}
          aria-expanded={search !== null && fold.open}
          onClick={() => {
            setSearch(search === null || !fold.open ? '' : null)
            fold.onOpenChange(true)
          }}
        >
          {search !== null && fold.open ? <X /> : <Search />}
        </Button>
      }
    >
      {search !== null && (
        <Input
          density="compact"
          className="mb-1"
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setSearch(null)
            }
          }}
        />
      )}
      {matches.length ? (
        matches.map((pin) => {
          const name = pinLabel(pin)
          const Icon = 'path' in pin ? FileText : MessageSquare
          return (
            <div
              key={pinId(pin)}
              className="group/pin flex min-w-0 items-center rounded-md pr-1 hover:bg-accent"
            >
              <Button
                variant="ghost-inset"
                size="sm"
                title={'path' in pin ? pin.path : name}
                disabled={offline}
                className="h-7 min-w-0 flex-1 justify-start"
                onClick={() => void open(pin)}
              >
                <Icon className="size-3.5 text-muted-foreground" />
                <span className="truncate font-normal">{name}</span>
              </Button>
              <span className="flex can-hover:opacity-0 group-hover/pin:opacity-100 group-focus-within/pin:opacity-100">
                <Button
                  variant="ghost-muted-inset"
                  size="icon-xs"
                  title={t('bots.homePins.unpin', 'Unpin')}
                  aria-label={t('bots.homePins.removeName', 'Unpin {{name}}', { name })}
                  onClick={async () => {
                    if (await savePin(storageKey, pin, true)) {
                      toast.success(t('bots.homePins.removed', 'Unpinned'))
                    }
                  }}
                >
                  <PinOff />
                </Button>
              </span>
            </div>
          )
        })
      ) : (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {t('bots.homePins.noMatch', 'No matching pins')}
        </p>
      )}
    </BotPanelSection>
  )
}

export function BotHomePins({ bot, offline }: Props) {
  const key = useHomePinsKey(bot)
  return key ? <PinList key={key} bot={bot} offline={offline} storageKey={key} /> : null
}
