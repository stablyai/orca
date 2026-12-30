import { useCallback, useLayoutEffect, useRef } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** Back and reopening the same item starts a different visit, even while the panel stays mounted. */
export function useBotItemVisit(shown: boolean, page: string, client: RpcClient | null) {
  const visit = useRef<object | null>(null)
  useLayoutEffect(() => {
    visit.current = shown ? {} : null
    return () => {
      visit.current = null
    }
  }, [shown, page, client])
  return useCallback(() => {
    const started = visit.current
    return () => started !== null && started === visit.current
  }, [])
}
