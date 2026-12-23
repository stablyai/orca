import { useState } from 'react'
import { MessageSquare, PinOff, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import type { Bot } from '../../../../../shared/bot-types'
import { BotPanelSection } from '../BotPanelSection'
import { useBotPanelFold } from '../use-bot-panel-fold'
import { openBotChatTab } from '../bot-session-open'
import { pinId, savePin, useHomePins, useHomePinsKey, type HomePin } from './home-pins'

function PinList({ bot, storageKey }: { bot: Bot; storageKey: string }) {
  const t = useTranslate()
  const pins = useHomePins(storageKey)
  const fold = useBotPanelFold(storageKey, 'pins')
  const [search, setSearch] = useState<string | null>(null)
  const needle = search?.trim().toLowerCase()
  if (!pins || pins.length === 0) {
    return null
  }
  const matches = pins.filter((pin) => !needle || pin.title.toLowerCase().includes(needle))
  const searchLabel = t('bots.pins.search', 'Search pins')
  async function open(pin: HomePin): Promise<void> {
    try {
      if (await openBotChatTab(bot, pin.sessionId)) {
        targetBotLinkItem(pin.sessionId, pin.messageId)
        return
      }
    } catch {
      // The pin stays available for retry after reconnecting.
    }
    toast.error(
      t('bots.pins.unavailable', 'Could not open this pin. Check the source and your access.')
    )
  }
  return (
    <BotPanelSection
      title={t('bots.pins.heading', 'Pinned')}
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
          const name = pin.title
          return (
            <div
              key={pinId(pin)}
              className="group/pin flex min-w-0 items-center rounded-md pr-1 hover:bg-accent"
            >
              <Button
                variant="ghost-inset"
                size="sm"
                title={name}
                className="h-7 min-w-0 flex-1 justify-start"
                onClick={() => void open(pin)}
              >
                <MessageSquare className="size-3.5 text-muted-foreground" />
                <span className="truncate font-normal">{name}</span>
              </Button>
              <span className="flex can-hover:opacity-0 group-hover/pin:opacity-100 group-focus-within/pin:opacity-100">
                <Button
                  variant="ghost-muted-inset"
                  size="icon-xs"
                  title={t('bots.pins.unpin', 'Unpin')}
                  aria-label={t('bots.pins.removeName', 'Unpin {{name}}', { name })}
                  onClick={() => {
                    if (savePin(storageKey, pin, true)) {
                      toast.success(t('bots.pins.removed', 'Unpinned'))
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
          {t('bots.pins.noMatch', 'No matching pins')}
        </p>
      )}
    </BotPanelSection>
  )
}

export function BotHomePins({ bot }: { bot: Bot }) {
  const key = useHomePinsKey(bot)
  return key ? <PinList key={key} bot={bot} storageKey={key} /> : null
}
