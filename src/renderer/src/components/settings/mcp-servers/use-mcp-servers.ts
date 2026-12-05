// The picked host's MCP servers for Settings: its list and the servers found in its agents, re-read
// whenever any client changes them, plus one problems check per page visit.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotToolProblem } from '../../../../../shared/bot-tools'
import type { DiscoveredMcpServer } from '../../../../../shared/mcp-servers/mcp-servers'
import { newMcpProblemsRequestId } from '../../../../../shared/agent-session/view/agent-session-mcp-server-presentation'
import { onMcpServersChanged } from '@/lib/mcp-servers-changed-window-event'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  cancelMcpServerProblems,
  discoverMcpServers,
  readMcpServerCheck,
  readMcpServerList,
  type McpServerList
} from '@/runtime/mcp-servers/mcp-servers-client'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'

export type McpServersState = {
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
  refreshing: boolean
  checkingProblems: boolean
  reload: () => void
  refresh: () => void
  checkProblems: (ids?: readonly string[]) => Promise<Record<string, BotToolProblem> | null>
}

type HostScopedState = {
  hostId: string
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
}

type BasisObservation = { basis: string | undefined; order: number }

function emptyState(hostId: string): HostScopedState {
  return { hostId, list: null, discovered: [], problems: {}, error: null }
}

function pruneStaleProblems(
  previousList: McpServerList | null,
  nextList: McpServerList,
  problems: Record<string, BotToolProblem>
): Record<string, BotToolProblem> {
  const keys = Object.keys(problems)
  if (keys.length === 0) {
    return problems
  }
  const previousDetailById = new Map(
    (previousList?.servers ?? []).map((server) => [server.id, server.detail])
  )
  const nextById = new Map(nextList.servers.map((server) => [server.id, server]))
  let changed = false
  const kept: Record<string, BotToolProblem> = {}
  for (const id of keys) {
    const server = nextById.get(id)
    const previousDetail = previousDetailById.get(id)
    if (server && (previousDetail === undefined || previousDetail === server.detail)) {
      kept[id] = problems[id]!
    } else {
      changed = true
    }
  }
  return changed ? kept : problems
}

/**
 * `withChecks`: also the servers found in the host's agents and one problems check, which starts the
 * servers; only the list page shows them.
 */
export function useMcpServers(target: RuntimeClientTarget, withChecks = false): McpServersState {
  const host = useStableMcpTarget(target)
  const hostId = getRuntimeTargetHostId(host)
  const [state, setState] = useState<HostScopedState>(() => emptyState(hostId))
  const [refreshing, setRefreshing] = useState(false)
  const [checkingProblems, setCheckingProblems] = useState(false)
  // Only the newest read lands: a slow one must not overwrite a later change.
  const generation = useRef(0)
  // The settings the shown check ran under: a list read after it naming others makes it old, even
  // when the change's own notice never arrived.
  const observation = useRef(0)
  const shownBasis = useRef<BasisObservation | undefined>(undefined)
  const listedBasis = useRef<BasisObservation | undefined>(undefined)
  const problemsRequestRef = useRef<{ host: RuntimeClientTarget; requestId: string } | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const cancelActiveProblemsCheck = useCallback(() => {
    const active = problemsRequestRef.current
    if (active) {
      problemsRequestRef.current = null
      cancelMcpServerProblems(active.host, active.requestId)
    }
  }, [])

  const readList = useCallback((): Promise<boolean> => {
    const current = ++generation.current
    const order = ++observation.current
    return Promise.all([
      readMcpServerList(host),
      withChecks ? discoverMcpServers(host).catch(() => []) : []
    ]).then(
      ([nextList, nextDiscovered]) => {
        if (mountedRef.current && generation.current === current) {
          const basis = nextList.checkBasis
          listedBasis.current = { basis, order }
          const basisChanged =
            shownBasis.current !== undefined &&
            order > shownBasis.current.order &&
            basis !== undefined &&
            basis !== shownBasis.current.basis
          if (basisChanged) {
            shownBasis.current = undefined
          }
          setState((prev) => {
            const base = prev.hostId === hostId ? prev : emptyState(hostId)
            return {
              hostId,
              list: nextList,
              discovered: nextDiscovered,
              problems: basisChanged ? {} : pruneStaleProblems(base.list, nextList, base.problems),
              error: null
            }
          })
        }
        return true
      },
      (caught: unknown) => {
        if (mountedRef.current && generation.current === current) {
          const message = botToolErrorMessage(caught)
          setState((prev) => {
            const base = prev.hostId === hostId ? prev : emptyState(hostId)
            return { ...base, hostId, error: message }
          })
        }
        return false
      }
    )
  }, [host, hostId, withChecks])

  const reload = useCallback(() => {
    void readList()
  }, [readList])

  const checkProblems = useCallback(
    async (ids?: readonly string[]): Promise<Record<string, BotToolProblem> | null> => {
      cancelActiveProblemsCheck()
      const requestId = newMcpProblemsRequestId()
      const order = ++observation.current
      problemsRequestRef.current = { host, requestId }
      setCheckingProblems(true)
      return readMcpServerCheck(host, {
        ...(ids ? { ids } : {}),
        requestId
      })
        .then(({ problems: found, checkBasis }) => {
          if (mountedRef.current && problemsRequestRef.current?.requestId === requestId) {
            problemsRequestRef.current = null
            const listed = listedBasis.current
            if (
              listed !== undefined &&
              listed.order > order &&
              listed.basis !== undefined &&
              checkBasis !== undefined &&
              listed.basis !== checkBasis
            ) {
              return null
            }
            if (!ids) {
              shownBasis.current =
                checkBasis === undefined ? undefined : { basis: checkBasis, order }
            }
            setState((prev) => {
              const base = prev.hostId === hostId ? prev : emptyState(hostId)
              if (!ids) {
                return { ...base, hostId, problems: found }
              }
              const nextProblems = { ...base.problems }
              for (const id of ids) {
                if (found[id]) {
                  nextProblems[id] = found[id]
                } else {
                  delete nextProblems[id]
                }
              }
              return { ...base, hostId, problems: nextProblems }
            })
            return found
          }
          return null
        })
        .catch(() => {
          // A check that can't run leaves the rows as the list says them.
          return null
        })
        .finally(() => {
          if (mountedRef.current && problemsRequestRef.current?.requestId === requestId) {
            problemsRequestRef.current = null
          }
          if (mountedRef.current && problemsRequestRef.current === null) {
            setCheckingProblems(false)
          }
        })
    },
    [cancelActiveProblemsCheck, host, hostId]
  )

  const refresh = useCallback(() => {
    setRefreshing(true)
    shownBasis.current = undefined
    setState((prev) => ({
      ...(prev.hostId === hostId ? prev : emptyState(hostId)),
      hostId,
      problems: {}
    }))
    const tasks: Promise<unknown>[] = [readList()]
    if (withChecks) {
      tasks.push(checkProblems())
    }
    void Promise.all(tasks).finally(() => {
      if (mountedRef.current) {
        setRefreshing(false)
      }
    })
  }, [checkProblems, hostId, readList, withChecks])

  useEffect(() => {
    setState(emptyState(hostId))
    reload()
    return onMcpServersChanged(reload, hostId)
  }, [hostId, reload])

  useEffect(() => {
    if (!withChecks) {
      return
    }
    void checkProblems()
    // The list or its agents' Arguments changed: the check no longer says how they are now.
    const stopListening = onMcpServersChanged(() => {
      shownBasis.current = undefined
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
      setState((prev) => (prev.hostId === hostId ? { ...prev, problems: {} } : prev))
    }, hostId)
    return () => {
      shownBasis.current = undefined
      stopListening()
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
    }
  }, [cancelActiveProblemsCheck, checkProblems, hostId, withChecks])

  const scoped = state.hostId === hostId ? state : emptyState(hostId)
  return {
    list: scoped.list,
    discovered: scoped.discovered,
    problems: scoped.problems,
    error: scoped.error,
    refreshing,
    checkingProblems,
    reload,
    refresh,
    checkProblems
  }
}

/** One target object per host, so effects keyed by it run once per host, not once per render. */
export function useStableMcpTarget(target: RuntimeClientTarget): RuntimeClientTarget {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  return useMemo(
    () => (environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }),
    [environmentId]
  )
}
