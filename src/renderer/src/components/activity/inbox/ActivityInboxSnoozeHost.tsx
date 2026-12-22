// Isolated sibling owner for Activity Inbox row snooze: holds useBotItemSnoozing, its draft state,
// and the single BotItemSnoozeDialog outside the conditional list so picker edits never re-render
// ActivityInbox or invalidate row context.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  pick: (target: ActivityInboxSnoozeTarget, onCancel?: () => void) => boolean
}

function isAdmissibleSnoozeTarget(target: ActivityInboxSnoozeTarget): boolean {
  return (
    target.bot.hostId.length > 0 &&
    target.bot.id.length > 0 &&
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
  const pickItemSnooze = useCallback(
    (target: ActivityInboxSnoozeTarget, onCancel?: () => void): boolean =>
      commandsRef.current?.pick(target, onCancel) ?? false,
    []
  )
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
  const pendingCancelRef = useRef<{ clone: BotItem; restore: () => void } | null>(null)
  const resolveBot = useCallback(
    (item: BotItem): BotRef => {
      if (pendingCancelRef.current?.clone === item) {
        pendingCancelRef.current = null
      }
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
  const dialogOpen =
    React.isValidElement<{ open?: boolean }>(snoozing.dialog) && snoozing.dialog.props.open === true
  const prevDialogOpenRef = useRef(dialogOpen)

  useLayoutEffect(() => {
    snoozingRef.current = snoozing
  })

  useEffect(() => {
    const wasOpen = prevDialogOpenRef.current
    prevDialogOpenRef.current = dialogOpen
    if (!wasOpen || dialogOpen) {
      return
    }
    const pending = pendingCancelRef.current
    pendingCancelRef.current = null
    if (!pending) {
      return
    }
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      if (!active || active === document.body || active.closest('[role="dialog"]') !== null) {
        pending.restore()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [dialogOpen])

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
      pick: (target, onCancel) => {
        const clone = bindClone(target)
        if (!clone) {
          return false
        }
        pendingCancelRef.current = onCancel ? { clone, restore: onCancel } : null
        snoozingRef.current.pick([clone])
        return true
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
