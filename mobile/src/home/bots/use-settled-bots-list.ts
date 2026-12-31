import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// As long as the launch picture waits for Home's rows.
const SETTLE_LIMIT_MS = 3_000

/** Whose bots a list holds, in any order: reconnecting re-sorts the computers, which must not drop the list. */
export function botsListScope(
  account: string | null | undefined,
  computers: readonly { id: string; generation: number | undefined }[],
  shareKeys: readonly string[]
): string {
  const generations = computers.map(({ id, generation }) => JSON.stringify([id, generation]))
  return JSON.stringify([account, generations.sort(), [...shareKeys].sort()])
}

/**
 * What the Bots tab draws while computers answer: the last list it drew, or null before the first.
 * A wait ends once they settle or have been watched for `SETTLE_LIMIT_MS`; a changed `scope` drops the kept list.
 */
export function useSettledBotsList<T>(input: {
  current: T
  scope: string
  settled: boolean
  /** Rows' items are on their first read: it prolongs a wait but never starts one. */
  loading: boolean
  /** Home is on screen in the foreground. */
  watching: boolean
}): T | null {
  const { current, scope, settled, loading, watching } = input
  const [shownPhase, setPhase] = useState<'waiting' | 'over' | 'idle'>('waiting')
  let phase = shownPhase
  if (settled && (!loading || phase === 'idle')) {
    phase = 'idle'
  } else if (phase === 'idle' || !watching) {
    phase = 'waiting'
  }
  if (phase !== shownPhase) {
    setPhase(phase)
  }
  useEffect(() => {
    if (phase !== 'waiting' || !watching) {
      return undefined
    }
    const timer = setTimeout(() => setPhase('over'), SETTLE_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [phase, watching])
  const kept = useRef<{ list: T; scope: string } | null>(null)
  let list: T | null = current
  if (phase === 'waiting') {
    list = kept.current?.scope === scope ? kept.current.list : kept.current && current
  }
  useLayoutEffect(() => {
    if (list !== null && (watching || kept.current?.scope !== scope)) {
      kept.current = { list, scope }
    }
  }, [list, scope, watching])
  return list
}
