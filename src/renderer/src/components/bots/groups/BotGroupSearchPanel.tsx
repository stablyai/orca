import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotGroupPost } from '@/lib/bot-group-post-target'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupSearchHit } from '../../../../../shared/bots/groups/bot-group-room-marks'
import { toast } from 'sonner'
import { botErrorText } from '../core/bot-presentation'

const TYPING_PAUSE_MS = 200

/** Finds posts by their words in every room of the group; choosing one opens its room there. */
export function BotGroupSearchPanel({
  group,
  onOpened
}: {
  group: BotGroup
  onOpened: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ query: string; hits: BotGroupSearchHit[] } | null>(null)
  const [failed, setFailed] = useState<{ query: string; error: string } | null>(null)
  const words = query.trim()
  const { hostId, id: groupId } = group
  useEffect(() => {
    if (!words) {
      return
    }
    let closed = false
    const timer = setTimeout(() => {
      void callBotRpc<{ hits: BotGroupSearchHit[] }>({ hostId }, 'bots.groups.search', {
        groupId,
        query: words
      })
        .then(({ hits }) => {
          if (!closed) {
            setFound({ query: words, hits })
            setFailed(null)
          }
        })
        .catch(
          (failure: unknown) => !closed && setFailed({ query: words, error: botErrorText(failure) })
        )
    }, TYPING_PAUSE_MS)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [words, hostId, groupId])
  const label = t('bots.groups.search.open', 'Search this group')
  const open = (hit: BotGroupSearchHit) => {
    onOpened()
    void openBotGroupPost({ groupId, threadId: hit.threadId, postId: hit.postId }, group).catch(
      (failure: unknown) => toast.error(botErrorText(failure))
    )
  }
  return (
    <div className="space-y-2 p-2">
      <div>
        <Input
          autoFocus
          aria-label={label}
          placeholder={label}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {words && failed?.query === words ? (
        <p role="alert" className="text-xs text-destructive">
          {failed.error}
        </p>
      ) : words && found?.query === words ? (
        found.hits.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('bots.groups.search.none', 'No messages found')}
          </p>
        ) : (
          <ul className="scrollbar-sleek max-h-80 overflow-y-auto">
            {found.hits.map((hit) => (
              <li key={hit.postId}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => open(hit)}
                >
                  <span className="flex items-baseline gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium text-foreground">
                        {hit.author.id === null
                          ? t('bots.groups.post.you', 'You')
                          : hit.author.name}
                      </span>
                      {hit.threadTitle ? ` · ${hit.threadTitle}` : null}
                    </span>
                    <span className="shrink-0">
                      {new Date(hit.at).toLocaleDateString(intlLocale)}
                    </span>
                  </span>
                  <span className="line-clamp-2 text-[13px] [overflow-wrap:anywhere]">
                    {hit.text}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}
