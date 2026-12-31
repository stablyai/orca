import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CALM_STATUS_REVEAL_DELAY_MS } from '#shared/remote-runtime/connection-status/calm-status-reveal'
import { liveHostAgents, type AgentListInput } from '../agents/agent-list-rows'

const idsIn = (key: string): string[] => key.split('\n').filter(Boolean)

export type HomeAnswers = Readonly<{
  /** Computers whose lists are current. */
  answering: ReadonlySet<string>
  /** When each other computer stopped answering; none for one that has yet to answer. */
  silentSince: Readonly<Record<string, number>>
  /** Some connected computer refused its first list, so nothing is known of what waits on it. */
  refused: boolean
}>

/**
 * Which computers Home may speak for. A computer answers from its first list on a connection
 * (use-home-reads-vouch says how long one counts); a refused read after it gets a moment to be made again.
 */
export function useHomeAnswers({ hosts, hostStates, worktreeInfo }: AgentListInput): HomeAnswers {
  const listed = (id: string) => liveHostAgents(worktreeInfo[id], hostStates[id]) !== undefined
  const [current, setCurrent] = useState('')
  const before = new Set(idsIn(current))
  const next = hosts
    .map(({ id }) => id)
    .filter(
      (id) =>
        listed(id) ||
        (before.has(id) && hostStates[id] === 'connected' && worktreeInfo[id]?.agents !== undefined)
    )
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
  const refused = hosts.some(({ id }) => {
    const info = hostStates[id] === 'connected' ? worktreeInfo[id] : undefined
    return info?.catalogUnavailable === true && !info.agents && !info.lastSeenAgents
  })
  return useMemo(() => {
    const answering = new Set(idsIn(current))
    const paired = new Set(hosts.map(({ id }) => id))
    return {
      answering,
      refused,
      silentSince: Object.fromEntries(
        Object.entries(endedAt).filter(([id]) => paired.has(id) && !answering.has(id))
      )
    }
  }, [current, endedAt, hosts, refused])
}
