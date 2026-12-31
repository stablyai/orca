import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { createStructuredSessionSelectionController } from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { persistMobileStructuredOptionPicks } from './mobile-native-chat-session-option-persistence'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

/** Temporary operations belong to one phone authority, above its queried host answer. */
export function useMobileStructuredSelectionController(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  onRevalidate: () => void
  onSaveFailed?: (message: string) => void
}) {
  const { agent, client, sessionId, onRevalidate, onSaveFailed } = args
  const saveFailed = useRef(onSaveFailed)
  useLayoutEffect(() => {
    saveFailed.current = onSaveFailed
  })
  const clientGeneration = useSyncExternalStore(client?.onStateChange ?? (() => () => {}), () =>
    client?.getGeneration?.()
  )
  const scope = useMemo(
    () =>
      recomputeOn([sessionId], () => {
        let attached = true
        const controller = createStructuredSessionSelectionController(
          (picks, speed) => {
            if (agent) {
              return persistMobileStructuredOptionPicks({
                client,
                agent,
                picks,
                sessionId,
                speed,
                onFailed: (message) => attached && saveFailed.current?.(message)
              })
            }
          },
          () => attached,
          agent ?? undefined
        )
        return {
          controller,
          attach: () => {
            attached = true
          },
          detach: () => {
            attached = false
            controller.abandon()
          }
        }
      }),
    [agent, client, sessionId]
  )
  const { controller } = scope
  useEffect(() => {
    scope.attach()
    return scope.detach
  }, [scope])
  const selectionRevision = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const terminal = controller.terminalSnapshot()
  useEffect(() => {
    if (terminal) {
      onRevalidate()
    }
  }, [terminal, onRevalidate])
  useEffect(() => {
    return client?.onStateChange((state) => {
      if (state === 'connected') {
        onRevalidate()
      }
    })
  }, [client, controller, onRevalidate])
  return { controller, selectionRevision, clientGeneration }
}
