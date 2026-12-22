// Isolated sibling owner for Activity Inbox row snooze: holds useBotItemSnoozing, its draft state,
// and the single BotItemSnoozeDialog outside the conditional list so picker edits never re-render
// ActivityInbox or invalidate row context.
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { isBotHostDown } from '@/lib/bot-host-views'
import { useBotItemSnoozing } from '@/components/bots/items/BotItemSnooze'
import { isOpenBotItemStatus, type BotItem } from '../../../../../shared/bots/bot-items'
import type {
  ActivityInboxRowContextValue,
  ActivityInboxRowHandlers
} from './ActivityInboxRowControls'

export type ActivityInboxSnoozeTarget = {
  bot: BotRef
  item: BotItem
}

export type ActivityInboxSnoozeCommands = {
  snooze: (target: ActivityInboxSnoozeTarget, until: number | null) => void
  pick: (target: ActivityInboxSnoozeTarget) => void
}

function isAdmissibleSnoozeTarget(target: ActivityInboxSnoozeTarget): boolean {
  return (
    typeof target.bot.hostId === 'string' &&
    target.bot.hostId.length > 0 &&
    typeof target.bot.id === 'string' &&
    target.bot.id.length > 0 &&
    typeof target.item.uid === 'string' &&
    target.item.uid.length > 0 &&
    isOpenBotItemStatus(target.item.status) &&
    !isBotHostDown(target.bot.hostId)
  )
}

export function useActivityInboxSnooze(rowHandlers: ActivityInboxRowHandlers): {
  commandsRef: React.RefObject<ActivityInboxSnoozeCommands | null>
  rowHandlers: ActivityInboxRowContextValue
} {
  const commandsRef = useRef<ActivityInboxSnoozeCommands | null>(null)
  const snoozeItem = useCallback((target: ActivityInboxSnoozeTarget, until: number | null) => {
    commandsRef.current?.snooze(target, until)
  }, [])
  const pickItemSnooze = useCallback((target: ActivityInboxSnoozeTarget) => {
    commandsRef.current?.pick(target)
  }, [])
  const extended = useMemo<ActivityInboxRowContextValue>(
    () => ({ ...rowHandlers, snoozeItem, pickItemSnooze }),
    [rowHandlers, snoozeItem, pickItemSnooze]
  )
  return { commandsRef, rowHandlers: extended }
}

export const ActivityInboxSnoozeHost = React.memo(function ActivityInboxSnoozeHost({
  commandsRef
}: {
  commandsRef: React.RefObject<ActivityInboxSnoozeCommands | null>
}): React.JSX.Element {
  // One WeakMap per mounted host retains every admitted per-invocation clone's copied BotRef
  // through delayed dialog confirmation, filtering, refreshes, and row removal.
  const botByItem = useState(() => new WeakMap<BotItem, BotRef>())[0]
  const resolveBot = useCallback(
    (item: BotItem): BotRef => {
      const ref = botByItem.get(item)
      if (!ref) {
        throw new Error('Unbound ActivityInbox snooze target')
      }
      return ref
    },
    [botByItem]
  )
  const snoozing = useBotItemSnoozing(resolveBot)
  const snoozingRef = useRef(snoozing)

  useLayoutEffect(() => {
    snoozingRef.current = snoozing
  })

  const bindClone = useCallback(
    (target: ActivityInboxSnoozeTarget): BotItem | null => {
      if (!isAdmissibleSnoozeTarget(target)) {
        return null
      }
      const clone: BotItem = { ...target.item }
      botByItem.set(clone, { hostId: target.bot.hostId, id: target.bot.id })
      return clone
    },
    [botByItem]
  )

  const commands = useMemo<ActivityInboxSnoozeCommands>(
    () => ({
      snooze: (target, until) => {
        const clone = bindClone(target)
        if (clone) {
          snoozingRef.current.snooze([clone], until)
        }
      },
      pick: (target) => {
        const clone = bindClone(target)
        if (clone) {
          snoozingRef.current.pick([clone])
        }
      }
    }),
    [bindClone]
  )

  useLayoutEffect(() => {
    commandsRef.current = commands
    return () => {
      if (commandsRef.current === commands) {
        commandsRef.current = null
      }
    }
  }, [commandsRef, commands])

  return <>{snoozing.dialog}</>
})
