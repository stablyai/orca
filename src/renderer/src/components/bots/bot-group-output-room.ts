import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotGroupMessage, BotGroupTurn } from '../../../../shared/bots/bot-group'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'

export type BotGroupOutputRoom = {
  rows: BotGroupTranscriptRows
  turns: ReadonlyMap<string, { turn: Pick<BotGroupTurn, 'botId' | 'botName'>; createdAt: number }>
  fileContexts: ReturnType<typeof useBotGroupFileContexts>
  tabId: string
  loadEarlier: (() => void) | null
  jumpToTurn: (operationId: string) => void
}

// The retained room owns its projected transcript and per-bot file contexts.
const rooms = new Map<string, BotGroupOutputRoom>()
const listeners = new Set<() => void>()

export function readBotGroupOutputRoom(key: string | null): BotGroupOutputRoom | null {
  return key ? (rooms.get(key) ?? null) : null
}

export function subscribeBotGroupOutputRoom(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function publishBotGroupOutputRoom(key: string, room: BotGroupOutputRoom): () => void {
  rooms.set(key, room)
  for (const listener of listeners) {
    listener()
  }
  return () => {
    if (rooms.get(key) === room) {
      rooms.delete(key)
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

export function useBotGroupOutputRoom(
  group: BotRef | undefined,
  {
    rows,
    messages,
    fileContexts,
    tabId,
    loadEarlier,
    transcript
  }: Omit<BotGroupOutputRoom, 'turns' | 'jumpToTurn'> & {
    messages: readonly BotGroupMessage[]
    transcript: RefObject<HTMLDivElement | null>
  }
): void {
  const key = group ? botRefKey(group) : null
  const turns = useMemo(
    () =>
      new Map(
        messages.flatMap((message) =>
          message.turns.map(
            (turn) => [turn.operationId, { turn, createdAt: message.createdAt }] as const
          )
        )
      ),
    [messages]
  )
  const jumpToTurn = useCallback(
    (operationId: string) => {
      transcript.current
        ?.querySelector(`[data-group-turn="${CSS.escape(operationId)}"]`)
        ?.scrollIntoView({ block: 'start', inline: 'nearest' })
    },
    [transcript]
  )
  useEffect(
    () =>
      key
        ? publishBotGroupOutputRoom(key, {
            rows,
            turns,
            fileContexts,
            tabId,
            loadEarlier,
            jumpToTurn
          })
        : undefined,
    [key, rows, turns, fileContexts, tabId, loadEarlier, jumpToTurn]
  )
}
