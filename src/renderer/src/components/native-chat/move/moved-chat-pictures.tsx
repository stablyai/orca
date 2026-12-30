import { createContext, useMemo, useSyncExternalStore } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_MOVED_FROM_LEAD,
  AGENT_SESSION_MOVED_FROM_PRESENTATION
} from '#shared/agent-session/lifecycle/agent-session-moved-to'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useSessionFeed } from '../session/status/structured-agent-session-status-hooks'

/** Messages from before `arrivedAt` were written on `computer`, where a missing picture still is. */
export type MovedChatPictures = { computer: string; arrivedAt: number }

export const MovedChatPicturesContext = createContext<MovedChatPictures | null>(null)

/** Reads the rows only of a chat its host says came from another computer. */
export function useMovedChatPictures(
  sessionId: string,
  target: RuntimeClientTarget,
  journalItems: readonly AgentJournalRenderItem[]
): MovedChatPictures | null {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const moved = useSyncExternalStore(
    subscribe,
    () => feed.getNamingSnapshot().get(sessionId)?.movedFrom !== undefined
  )
  const rows = rowsBesideStreamedText(journalItems)
  return useMemo(() => {
    const row = moved
      ? rows.findLast(
          ({ body }) =>
            body.kind === 'status' && body.presentation === AGENT_SESSION_MOVED_FROM_PRESENTATION
        )
      : undefined
    return row?.body.kind === 'status'
      ? {
          computer: row.body.text.slice(AGENT_SESSION_MOVED_FROM_LEAD.length + 1),
          arrivedAt: row.observedAt
        }
      : null
  }, [moved, rows])
}

/** In the place of a picture that did not come along. */
export function PictureElsewhere({ computer }: { computer: string }): React.JSX.Element {
  const t = useTranslate()
  const text = t('components.native-chat.move.pictureElsewhere', 'Picture is on {{computer}}', {
    computer
  })
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 rounded-md bg-chat-canvas px-2 py-1 text-xs text-chat-foreground-faint"
      title={text}
    >
      <ImageOff className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  )
}
