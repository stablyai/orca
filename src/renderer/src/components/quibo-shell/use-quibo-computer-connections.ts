import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  computerConnectionSignature,
  parseComputerConnectionSignature,
  settledComputerConnection
} from './quibo-computer-connection'
import type { QuiboComputerConnection } from './quibo-shell-types'

const RECONNECT_GRACE_MS = 30_000

/** Each paired computer's connection by id, with a lost link turning offline after the grace time. */
export function useQuiboComputerConnections(): ReadonlyMap<string, QuiboComputerConnection> {
  // Why: select a primitive signature so unrelated host-status churn does not re-render the shell.
  const signature = useAppStoreKey('runtimeStatusByEnvironmentId', computerConnectionSignature)
  const [graceOver, setGraceOver] = useState<ReadonlySet<string>>(new Set())
  const lostAtRef = useRef(new Map<string, number>())

  useEffect(() => {
    const lostAt = lostAtRef.current
    const connections = parseComputerConnectionSignature(signature)
    const isLost = (id: string): boolean => connections.get(id) === 'reconnecting'
    for (const id of lostAt.keys()) {
      if (!isLost(id)) {
        lostAt.delete(id)
      }
    }
    setGraceOver((prev) => ([...prev].every(isLost) ? prev : new Set([...prev].filter(isLost))))
    const now = performance.now()
    for (const id of connections.keys()) {
      if (isLost(id) && !lostAt.has(id)) {
        lostAt.set(id, now)
      }
    }
    const waiting = [...lostAt].filter(([id]) => !graceOver.has(id))
    if (waiting.length === 0) {
      return
    }
    // Why: any computer's change restarts this effect, so the wait counts from when the link was lost.
    const since = Math.min(...waiting.map(([, at]) => at))
    const due = waiting.filter(([, at]) => at === since).map(([id]) => id)
    const timer = setTimeout(
      () => setGraceOver((prev) => new Set([...prev, ...due])),
      Math.max(0, since + RECONNECT_GRACE_MS - now)
    )
    return () => clearTimeout(timer)
  }, [signature, graceOver])

  return useMemo(() => {
    const byId = parseComputerConnectionSignature(signature)
    for (const [id, connection] of byId) {
      byId.set(id, settledComputerConnection(connection, graceOver.has(id)))
    }
    return byId
  }, [signature, graceOver])
}
