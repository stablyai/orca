import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CALM_STATUS_REVEAL_DELAY_MS } from '../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import { liveHostAgents, type AgentListInput } from '../agents/agent-list-rows'

const idsIn = (key: string): string[] => key.split('\n').filter(Boolean)

export type HomeAnswers = Readonly<{
  /** Computers whose lists are current. */
  answering: ReadonlySet<string>
  /** When each other computer stopped answering; none for one that has yet to answer. */
  silentSince: Readonly<Record<string, number>>
}>

/**
 * Which computers Home may speak for. A computer answers from its first list on a connection; a drop too
 * short to show, and the read after it, change nothing, but once a drop shows only a new list counts.
 */
export function useHomeAnswers({ hosts, hostStates, worktreeInfo }: AgentListInput): HomeAnswers {
  const listed = (id: string) => liveHostAgents(worktreeInfo[id], hostStates[id]) !== undefined
  const [current, setCurrent] = useState('')
  const before = new Set(idsIn(current))
  const next = hosts
    .map(({ id }) => id)
    .filter((id) => listed(id) || (before.has(id) && hostStates[id] === 'connected'))
    .sort()
  const nextKey = next.join('\n')
  if (nextKey !== current) {
    setCurrent(nextKey)
  }
  const unlisted = next.filter((id) => !listed(id)).join('\n')
  const unlistedAt = useRef<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    const now = Date.now()
    unlistedAt.current = new Map(
      idsIn(unlisted).map((id) => [id, unlistedAt.current.get(id) ?? now])
    )
    const timers = [...unlistedAt.current].map(([late, at]) =>
      setTimeout(
        () =>
          setCurrent((key) =>
            idsIn(key)
              .filter((id) => id !== late)
              .join('\n')
          ),
        at + CALM_STATUS_REVEAL_DELAY_MS - now
      )
    )
    return () => timers.forEach(clearTimeout)
  }, [unlisted])
  const [endedAt, setEndedAt] = useState<Readonly<Record<string, number>>>({})
  // Before paint, so a row never dims without its time.
  useLayoutEffect(
    () => () => {
      const at = Date.now()
      setEndedAt((all) => ({
        ...all,
        ...Object.fromEntries(idsIn(current).map((id) => [id, at]))
      }))
    },
    [current]
  )
  return useMemo(() => {
    const answering = new Set(idsIn(current))
    const paired = new Set(hosts.map(({ id }) => id))
    return {
      answering,
      silentSince: Object.fromEntries(
        Object.entries(endedAt).filter(([id]) => paired.has(id) && !answering.has(id))
      )
    }
  }, [current, endedAt, hosts])
}
