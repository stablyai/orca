import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import {
  rereadOrchestrationSessionWorkersOnNewRow,
  useOrchestrationSessionsWorkers
} from '@/lib/orchestration-session-workers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

/** Ask the host again for the chat's workers, as a started worker warrants. */
const NativeChatWorkersRereadContext = createContext<(() => void) | null>(null)

const NO_WORKERS: readonly OrchestrationSessionWorker[] = []

/** The workers this chat started, as its host records them: what a worker row's state badge reads. */
export const NativeChatWorkersContext =
  createContext<readonly OrchestrationSessionWorker[]>(NO_WORKERS)

/** What a message needs to recognise a worker's name; it changes only when a worker or its title does. */
export type NativeChatWorkerName = { dispatchId: string; title: string }

const NO_NAMES: readonly NativeChatWorkerName[] = []

export const NativeChatWorkerNamesContext = createContext<readonly NativeChatWorkerName[]>(NO_NAMES)

/** Newest first, so a repeated title means its latest worker; the same list while no name changes. */
function useStableWorkerNames(
  workers: readonly OrchestrationSessionWorker[]
): readonly NativeChatWorkerName[] {
  const key = JSON.stringify(
    [...workers]
      .sort((left, right) => right.startedAt - left.startedAt)
      .map(({ dispatchId, title }) => ({ dispatchId, title }))
  )
  return useMemo<readonly NativeChatWorkerName[]>(() => JSON.parse(key), [key])
}

export function useNativeChatWorkers(): readonly OrchestrationSessionWorker[] {
  return useContext(NativeChatWorkersContext)
}

export function NativeChatWorkersProvider({
  target,
  sessionId,
  visible,
  children
}: {
  target: RuntimeClientTarget
  sessionId: string
  visible: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const reread = useCallback(
    () => rereadOrchestrationSessionWorkersOnNewRow(target, sessionId),
    [target, sessionId]
  )
  const value = useMemo(() => reread, [reread])
  const sessionIds = useMemo(() => [sessionId], [sessionId])
  // The same shared feed the workers tray reads; it polls only while a worker runs.
  const workers = useOrchestrationSessionsWorkers(target, sessionIds, { visible }).get(sessionId)
  const names = useStableWorkerNames(workers ?? NO_WORKERS)
  return (
    <NativeChatWorkersRereadContext.Provider value={value}>
      <NativeChatWorkersContext.Provider value={workers ?? NO_WORKERS}>
        <NativeChatWorkerNamesContext.Provider value={names}>
          {children}
        </NativeChatWorkerNamesContext.Provider>
      </NativeChatWorkersContext.Provider>
    </NativeChatWorkersRereadContext.Provider>
  )
}

/** The feed polls only while a worker runs; a new transcript row may be the command that started one. */
export function useRereadWorkersOnNewRows(rowCount: number): void {
  const reread = useContext(NativeChatWorkersRereadContext)
  const seen = useRef(rowCount)
  useEffect(() => {
    if (rowCount !== seen.current) {
      seen.current = rowCount
      reread?.()
    }
  }, [reread, rowCount])
}
