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

  const dispatchSignature = useMemo(() => {
    const entries: string[] = []
    for (const [sessionId, ids] of dispatchesBySession) {
      entries.push(`${sessionId}\t${[...ids].toSorted().join('\0')}`)
    }
    return entries.toSorted().join('\n')
  }, [dispatchesBySession])

  const dispatchEntries = useMemo(
    () =>
      dispatchSignature
        ? dispatchSignature.split('\n').map((entry) => {
            const sep = entry.indexOf('\t')
            return [entry.slice(0, sep), entry.slice(sep + 1).split('\0')] as const
          })
        : [],
    [dispatchSignature]
  )

  const sessionIds = useMemo(
    () => (group ? dispatchEntries.map(([sessionId]) => sessionId) : []),
    [group, dispatchEntries]
  )

  const workersBySession = useOrchestrationSessionsWorkers(target, sessionIds, {
    visible: visible && Boolean(group) && sessionIds.length > 0
  })

  const workersBySessionRef = useRef(workersBySession)
  useEffect(() => {
    workersBySessionRef.current = workersBySession
  }, [workersBySession])

  const targetKey = target.kind === 'environment' ? target.environmentId : 'local'
  const requestedKeysRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const activeKeys = new Set<string>()
    if (group) {
      for (const [sessionId, dispatchIds] of dispatchEntries) {
        for (const dispatchId of dispatchIds) {
          activeKeys.add(`${targetKey}\0${sessionId}\0${dispatchId}`)
        }
      }
    }
    for (const key of requestedKeysRef.current) {
      if (!activeKeys.has(key)) {
        requestedKeysRef.current.delete(key)
      }
    }
    if (!visible || !group || dispatchEntries.length === 0) {
      return
    }
    for (const [sessionId, dispatchIds] of dispatchEntries) {
      const known = new Set(
        (workersBySessionRef.current.get(sessionId) ?? []).map((w) => w.dispatchId)
      )
      const pendingKeys: string[] = []
      for (const dispatchId of dispatchIds) {
        const key = `${targetKey}\0${sessionId}\0${dispatchId}`
        if (!known.has(dispatchId) && !requestedKeysRef.current.has(key)) {
          requestedKeysRef.current.add(key)
          pendingKeys.push(key)
        }
      }
      if (pendingKeys.length > 0) {
        void rereadOrchestrationSessionWorkersOnNewRow(target, sessionId).then((resolved) => {
          if (!resolved) {
            for (const key of pendingKeys) {
              requestedKeysRef.current.delete(key)
            }
          }
        })
      }
    }
  }, [dispatchEntries, group, target, targetKey, visible])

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
