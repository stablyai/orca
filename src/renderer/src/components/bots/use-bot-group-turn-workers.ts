import { useEffect, useMemo, useRef } from 'react'
import { botTarget } from '@/lib/bot-hosts'
import {
  rereadOrchestrationSessionWorkersOnNewRow,
  useOrchestrationSessionsWorkers
} from '@/lib/orchestration-session-workers'
import type { BotGroup, BotGroupMessage, BotGroupTurn } from '../../../../shared/bots/bot-group'
import type { BotGroupPostedReply } from '../../../../shared/bots/bot-group-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

const LOCAL_HOST = { hostId: LOCAL_EXECUTION_HOST_ID } as const
const EMPTY_DISPATCH_WORKERS: ReadonlyMap<string, OrchestrationSessionWorker> = new Map()

/** Subscribes to live orchestration workers only for member sessions whose loaded turns reference `workerDispatchIds`. */
export function useBotGroupTurnWorkers(
  group: BotGroup | undefined,
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] | undefined,
  visible: boolean
): ReadonlyMap<string, OrchestrationSessionWorker> {
  const target = useMemo(() => botTarget(group ?? LOCAL_HOST), [group])

  const dispatchesBySession = useMemo(() => {
    const bySession = new Map<string, Set<string>>()
    const collect = (turn: BotGroupTurn): void => {
      if (turn.revoked || !turn.workerDispatchIds?.length) {
        return
      }
      let ids = bySession.get(turn.sessionId)
      if (!ids) {
        ids = new Set()
        bySession.set(turn.sessionId, ids)
      }
      for (const id of turn.workerDispatchIds) {
        ids.add(id)
      }
    }
    for (const message of messages) {
      for (const turn of message.turns) {
        collect(turn)
      }
    }
    for (const posted of replies ?? []) {
      collect(posted.turn)
    }
    return bySession
  }, [messages, replies])

  const sessionIds = useMemo(
    () => (group ? [...dispatchesBySession.keys()].toSorted() : []),
    [group, dispatchesBySession]
  )

  const workersBySession = useOrchestrationSessionsWorkers(target, sessionIds, {
    visible: visible && Boolean(group) && sessionIds.length > 0
  })

  const requestedKeysRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!visible || !group || sessionIds.length === 0) {
      return
    }
    for (const [sessionId, dispatchIds] of dispatchesBySession) {
      const known = new Set((workersBySession.get(sessionId) ?? []).map((w) => w.dispatchId))
      let needsReread = false
      for (const dispatchId of dispatchIds) {
        const key = `${sessionId}\0${dispatchId}`
        if (!known.has(dispatchId) && !requestedKeysRef.current.has(key)) {
          requestedKeysRef.current.add(key)
          needsReread = true
        }
      }
      if (needsReread) {
        rereadOrchestrationSessionWorkersOnNewRow(target, sessionId)
      }
    }
  }, [dispatchesBySession, group, sessionIds.length, target, visible, workersBySession])

  return useMemo(() => {
    if (workersBySession.size === 0) {
      return EMPTY_DISPATCH_WORKERS
    }
    const byDispatch = new Map<string, OrchestrationSessionWorker>()
    for (const workers of workersBySession.values()) {
      for (const worker of workers) {
        byDispatch.set(worker.dispatchId, worker)
      }
    }
    return byDispatch.size > 0 ? byDispatch : EMPTY_DISPATCH_WORKERS
  }, [workersBySession])
}
