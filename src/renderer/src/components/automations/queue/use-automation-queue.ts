import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type {
  AutomationQueueItemInput,
  AutomationQueueStatus
} from '../../../../../shared/automations/queue/automation-queue-types'
import {
  addAutomationQueueItem,
  moveAutomationQueueItem,
  readAutomationQueueStatus,
  removeAutomationQueueItem,
  stopAutomationQueueFlow,
  type AutomationQueueHost
} from './automation-queue-client'

/** Flows advance step by step over minutes; a few seconds keeps the view current without load. */
export const AUTOMATION_QUEUE_POLL_MS = 5_000

type QueueState = {
  status: AutomationQueueStatus | null
  error: string | null
  loading: boolean
}

export type AutomationQueueActions = {
  refresh: () => void
  add: (item: AutomationQueueItemInput) => Promise<boolean>
  remove: (itemId: string) => void
  move: (itemId: string, index: number) => void
  stopFlow: (flowId: string) => void
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useAutomationQueue({
  enabled,
  automationId,
  host,
  hostKey
}: {
  enabled: boolean
  automationId: string | null
  host: AutomationQueueHost | null
  /** Stable identity of `host`, so a re-created object does not restart polling. */
  hostKey: string
}): QueueState & AutomationQueueActions {
  const [state, setState] = useState<QueueState>({ status: null, error: null, loading: false })
  const hostRef = useRef(host)
  useEffect(() => {
    hostRef.current = host
  }, [host])
  const [reloadToken, setReloadToken] = useState(0)
  const refresh = useCallback(() => setReloadToken((token) => token + 1), [])

  useEffect(() => {
    const current = hostRef.current
    if (!enabled || !automationId || !current) {
      setState({ status: null, error: null, loading: false })
      return
    }
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const status = await readAutomationQueueStatus(current, automationId)
        if (!cancelled) {
          setState({ status, error: null, loading: false })
        }
      } catch (error) {
        if (!cancelled) {
          setState((previous) => ({ ...previous, error: message(error), loading: false }))
        }
      }
    }
    setState((previous) =>
      previous.status?.automationId === automationId
        ? previous
        : { status: null, error: null, loading: true }
    )
    // Loads now, stops while the window is hidden and slows while unfocused.
    const uninstall = installWindowVisibilityInterval({
      run: () => void load(),
      intervalMs: AUTOMATION_QUEUE_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      cancelled = true
      uninstall()
    }
  }, [automationId, enabled, hostKey, reloadToken])

  const mutate = useCallback(
    async (change: (target: AutomationQueueHost, id: string) => Promise<unknown>) => {
      const current = hostRef.current
      if (!current || !automationId) {
        return false
      }
      const ok = await change(current, automationId).then(
        () => true,
        (error: unknown) => {
          toast.error(message(error))
          return false
        }
      )
      refresh()
      return ok
    },
    [automationId, refresh]
  )

  return {
    ...state,
    refresh,
    add: (item) => mutate((target, id) => addAutomationQueueItem(target, id, item)),
    remove: (itemId) => void mutate((target, id) => removeAutomationQueueItem(target, id, itemId)),
    move: (itemId, index) =>
      void mutate((target, id) => moveAutomationQueueItem(target, id, itemId, index)),
    stopFlow: (flowId) => void mutate((target, id) => stopAutomationQueueFlow(target, id, flowId))
  }
}
