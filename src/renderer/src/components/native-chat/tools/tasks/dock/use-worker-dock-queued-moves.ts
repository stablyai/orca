import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  queuedMoveAnswer,
  queuedMoveFailureToasts,
  queuedMoveToast
} from '../../../../../../../shared/orchestration/fleet-dashboard/fleet-queued-move'
import type { FleetTranslate } from '../../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'

type Watch = { dispatchIds: Set<string>; stop: (() => void) | null }

/** The queued moves a fleet stream frame says did not run, by Dispatch, worded as the Fleet page words them. */
function failedMoves(
  t: FleetTranslate,
  message: unknown
): { id: string; dispatchId: string; text: string }[] {
  const events: unknown =
    typeof message === 'object' && message !== null && 'events' in message ? message.events : null
  const byId = new Map<string, string>()
  for (const event of Array.isArray(events) ? events : []) {
    if (
      typeof event === 'object' &&
      event !== null &&
      'id' in event &&
      'dispatchId' in event &&
      typeof event.dispatchId === 'string'
    ) {
      byId.set(`fleet-queued-move-failed-${String(event.id)}`, event.dispatchId)
    }
  }
  return queuedMoveFailureToasts(t, message).flatMap((failure) => {
    const dispatchId = byId.get(failure.id)
    return dispatchId ? [{ ...failure, dispatchId }] : []
  })
}

/**
 * A dock move asked while the worker is in a turn is queued for the turn's end: say so, and say
 * why when it later does not run, instead of the row going quiet.
 */
export function useWorkerDockQueuedMoves(
  target: RuntimeClientTarget,
  openDispatchIds: ReadonlySet<string> | null,
  onFailed: (message: string) => void
): (dispatchId: string, request: () => Promise<unknown>) => Promise<unknown> {
  const t = useTranslate()
  const watch = useRef<Watch>({ dispatchIds: new Set(), stop: null })
  const failed = useRef(onFailed)
  useEffect(() => {
    failed.current = onFailed
  }, [onFailed])
  const close = useCallback(() => {
    watch.current.stop?.()
    watch.current = { dispatchIds: new Set(), stop: null }
  }, [])
  useEffect(() => close, [close, target])
  // A worker that moved, ended or left the dock has nothing left to tell.
  useEffect(() => {
    if (!openDispatchIds) {
      return
    }
    for (const id of watch.current.dispatchIds) {
      if (!openDispatchIds.has(id)) {
        watch.current.dispatchIds.delete(id)
      }
    }
    if (watch.current.dispatchIds.size === 0) {
      close()
    }
  }, [close, openDispatchIds])
  const open = useCallback(async (): Promise<void> => {
    if (watch.current.stop) {
      return
    }
    const current = watch.current
    const lost = () => {
      if (watch.current === current) {
        current.stop = null
      }
    }
    const handle = await subscribeRuntimeRpc(
      target,
      'orchestration.fleetSubscribe',
      {},
      {
        onEvent: (message) => {
          for (const failure of failedMoves(t, message)) {
            if (current.dispatchIds.delete(failure.dispatchId)) {
              toast.error(failure.text, { id: failure.id })
              failed.current(failure.text)
            }
          }
          if (current.dispatchIds.size === 0 && watch.current === current) {
            close()
          }
        },
        onError: lost,
        onClose: lost
      }
    ).catch(() => null)
    if (!handle) {
      return
    }
    if (watch.current === current) {
      current.stop = handle.unsubscribe
    } else {
      handle.unsubscribe()
    }
  }, [close, t, target])
  return useCallback(
    async (dispatchId, request) => {
      // Listening before the ask, so a queued move that fails at once is not missed.
      watch.current.dispatchIds.add(dispatchId)
      await open()
      let result: unknown
      try {
        result = await request()
      } catch (error) {
        watch.current.dispatchIds.delete(dispatchId)
        throw error
      }
      const queued = queuedMoveAnswer(result)
      if (!queued) {
        watch.current.dispatchIds.delete(dispatchId)
        if (watch.current.dispatchIds.size === 0) {
          close()
        }
        return result
      }
      const { text, warning } = queuedMoveToast(t, queued)
      if (warning) {
        toast.warning(text, { description: warning })
      } else {
        toast.success(text)
      }
      return result
    },
    [close, open, t]
  )
}
