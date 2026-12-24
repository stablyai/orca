import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { isBotItemUnseen } from '../../../../src/shared/bots/bot-item-groups'
import { mergeBotItemsByUid } from '../../../../src/shared/bots/bot-item-merge'
import { recomputeOn } from '../../hooks/recompute-on'
import { subscribeRuntimeClientEvents } from '../../transport/runtime-client-event-subscription'
import { usePhoneBotItems, type PhoneBotItems } from '../items/use-phone-bot-items'
import type { MobileBotTarget } from './all-mobile-bot-targets'
import { botTaskCompositeKey, type BotTaskRowEntry } from './bot-tasks-filter'

function TargetItemsReader({
  target,
  showing,
  reads,
  report,
  forget
}: {
  target: MobileBotTarget
  showing: boolean
  reads: number
  report: (key: string, items: PhoneBotItems) => void
  forget: (key: string) => void
}): null {
  useLayoutEffect(() => () => forget(target.key), [target.key, forget])
  const items = usePhoneBotItems({
    client: target.client,
    hostKey: target.hostKey,
    botId: target.bot.id,
    chatIds: null,
    showing,
    reads
  })
  useLayoutEffect(() => {
    report(target.key, items)
  }, [target.key, items, report])
  return null
}

/**
 * Aggregates `usePhoneBotItems` across every `MobileBotTarget` on all paired & relayed machines.
 * Subscribes to `botsChanged` on each unique client so items update live.
 */
export function useMobileBotTasksItems({
  targets,
  active
}: {
  targets: readonly MobileBotTarget[]
  active: boolean
}): {
  entries: BotTaskRowEntry[]
  readers: ReactNode
  loading: boolean
  anyFailed: boolean
  reads: number
  bumpReads: () => void
  retryAll: () => void
} {
  const [reads, setReads] = useState(0)
  const [version, setVersion] = useState(0)
  const byKeyRef = useRef(new Map<string, PhoneBotItems>())

  const bumpReads = useCallback(() => {
    setReads((n) => n + 1)
  }, [])

  // Subscribe to botsChanged notices on each connected client so task list stays live.
  useEffect(() => {
    if (!active) {
      return
    }
    const uniqueClients = new Set(
      targets.flatMap((target) => (target.client ? [target.client] : []))
    )
    const unsubs: (() => void)[] = []
    for (const client of uniqueClients) {
      const unsub = subscribeRuntimeClientEvents(client, {
        onReady: () => {
          setReads((n) => n + 1)
        },
        onLost: () => {},
        onEvent: (event) => {
          if (event.type === 'botsChanged') {
            setReads((n) => n + 1)
          }
        }
      })
      unsubs.push(unsub)
    }
    return () => {
      for (const unsub of unsubs) {
        unsub()
      }
    }
  }, [targets, active])

  const report = useCallback((key: string, items: PhoneBotItems) => {
    byKeyRef.current.set(key, items)
    setVersion((n) => n + 1)
  }, [])

  const forget = useCallback((key: string) => {
    if (byKeyRef.current.delete(key)) {
      setVersion((n) => n + 1)
    }
  }, [])

  const readers = useMemo(
    () => (
      <>
        {targets.map((target) => (
          <TargetItemsReader
            key={target.key}
            target={target}
            showing={active}
            reads={reads}
            report={report}
            forget={forget}
          />
        ))}
      </>
    ),
    [targets, active, reads, report, forget]
  )

  const { entries, loading, anyFailed } = useMemo(
    () =>
      recomputeOn([version], () => {
        const collected: BotTaskRowEntry[] = []
        let pendingCount = 0
        let failedCount = 0
        for (const target of targets) {
          const state = byKeyRef.current.get(target.key)
          if (!state) {
            if (target.online) {
              pendingCount += 1
            }
            continue
          }
          if (state.error !== null) {
            failedCount += 1
          }
          if (!state.read) {
            if (target.online && state.error === null) {
              pendingCount += 1
            }
            continue
          }
          const merged = mergeBotItemsByUid(state.read.items, state.items)
          for (const item of merged) {
            collected.push({
              compositeKey: botTaskCompositeKey(target.hostKey, item.uid),
              item,
              target,
              unseen: isBotItemUnseen(item, state.read.seenEventId)
            })
          }
        }
        return {
          entries: collected,
          loading: targets.length > 0 && collected.length === 0 && pendingCount > 0,
          anyFailed: failedCount > 0
        }
      }),
    [targets, version]
  )

  const retryAll = useCallback(() => {
    for (const state of byKeyRef.current.values()) {
      state.retry()
    }
    setReads((n) => n + 1)
  }, [])

  return { entries, readers, loading, anyFailed, reads, bumpReads, retryAll }
}
