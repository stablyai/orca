import { createContext, useMemo } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { agentJournalItemPosition } from '#shared/agent-session/journal/agent-session-journal-position'
import type {
  AgentJournalPosition,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_MOVED_AGAIN_ROW,
  AGENT_SESSION_MOVED_FROM_LEAD,
  AGENT_SESSION_MOVED_FROM_PRESENTATION
} from '#shared/agent-session/lifecycle/agent-session-moved-to'

/** Messages above `arrival` were written on `computer`, where a missing picture still is. */
export type MovedChatPictures = { computer: string; arrival: AgentJournalPosition }

export const MovedChatPicturesContext = createContext<MovedChatPictures | null>(null)

/** Reads the rows only of a chat its host says came from another computer. Null after a second
 *  move: nothing says which of the computers has the picture. */
export function useMovedChatPictures(
  moved: boolean,
  journalItems: readonly AgentJournalRenderItem[]
): MovedChatPictures | null {
  const rows = rowsBesideStreamedText(journalItems)
  const row = useMemo(
    () =>
      moved
        ? rows.findLast(
            ({ body }) =>
              body.kind === 'status' && body.presentation === AGENT_SESSION_MOVED_FROM_PRESENTATION
          )
        : undefined,
    [moved, rows]
  )
  return useMemo(
    () =>
      row?.body.kind === 'status' && row.itemId !== AGENT_SESSION_MOVED_AGAIN_ROW
        ? {
            computer: row.body.text.slice(AGENT_SESSION_MOVED_FROM_LEAD.length + 1),
            arrival: agentJournalItemPosition(row)
          }
        : null,
    [row]
  )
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
