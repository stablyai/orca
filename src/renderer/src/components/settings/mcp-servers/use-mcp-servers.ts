// The picked host's MCP servers for Settings: its list and the servers found in its agents, re-read
// whenever any client changes them, plus one problems check per page visit.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { sameBotToolSettings, type BotToolProblem } from '#shared/bot-tools'
import type { DiscoveredMcpServer } from '#shared/mcp-servers/mcp-servers'
import { onMcpServersChanged } from '@/lib/mcp-servers-changed-window-event'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  discoverMcpServers,
  readMcpServerList,
  readMcpServerProblems,
  type McpServerList
} from '@/runtime/mcp-servers/mcp-servers-client'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'

type McpServersState = {
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
  refreshing: boolean
  checkingProblems: boolean
  reload: () => void
  refresh: () => void
  checkProblems: (ids?: readonly string[]) => Promise<Record<string, BotToolProblem> | null>
  /** Drops what a check found, or is still finding, for a server whose saved values changed. */
  forgetProblem: (id: string) => void
  /** Reflects a completed enable/disable toggle immediately so a fresh check isn't filtered out. */
  applyServerEnabled: (id: string, enabled: boolean) => void
}

type HostScopedState = {
  hostId: string
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
}

function emptyState(hostId: string): HostScopedState {
  return { hostId, list: null, discovered: [], problems: {}, error: null }
}

function applyServerEnabledState(
  prev: HostScopedState,
  hostId: string,
  id: string,
  enabled: boolean
): HostScopedState {
  if (prev.hostId !== hostId || !prev.list) {
    return prev
  }
  const servers = prev.list.servers.map((entry) => {
    if (entry.id !== id) {
      return entry
    }
    if (enabled) {
      const { disabled: _disabled, ...rest } = entry
      return rest
    }
    return { ...entry, disabled: true as const }
  })
  if (enabled) {
    return { ...prev, list: { ...prev.list, servers } }
  }
  const problems = { ...prev.problems }
  delete problems[id]
  return { ...prev, list: { ...prev.list, servers }, problems }
}

/** Keeps the cached problems consistent with servers that were removed, changed, or disabled. */
function pruneStaleProblems(
  previousList: McpServerList | null,
  nextList: McpServerList,
  problems: Record<string, BotToolProblem>
): Record<string, BotToolProblem> {
  const keys = Object.keys(problems)
  if (keys.length === 0) {
    return problems
  }
  const previousById = new Map((previousList?.servers ?? []).map((server) => [server.id, server]))
  const nextById = new Map(nextList.servers.map((server) => [server.id, server]))
  let changed = false
  const kept: Record<string, BotToolProblem> = {}
  for (const id of keys) {
    const server = nextById.get(id)
    const previous = previousById.get(id)
    if (server && !server.disabled && (!previous || sameBotToolSettings(previous, server))) {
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
  const problemsRequestRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // A check the page started itself (a server's connection check) lets go with the page too.
      problemsRequestRef.current?.abort()
    }
  }, [])

  const cancelActiveProblemsCheck = useCallback(() => {
    problemsRequestRef.current?.abort()
    problemsRequestRef.current = null
  }, [])

  const readList = useCallback((): Promise<boolean> => {
    const current = ++generation.current
    return Promise.all([
      readMcpServerList(host),
      withChecks
        ? discoverMcpServers(host).then(
            (discovered) => ({ discovered, error: null }),
            (caught: unknown) => ({ discovered: null, error: botToolErrorMessage(caught) })
          )
        : { discovered: [], error: null }
    ]).then(
      ([nextList, scan]) => {
        if (mountedRef.current && generation.current === current) {
          setState((prev) => {
            const base = prev.hostId === hostId ? prev : emptyState(hostId)
            return {
              hostId,
              list: nextList,
              discovered: scan.discovered ?? base.discovered,
              problems: pruneStaleProblems(base.list, nextList, base.problems),
              error: scan.error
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
      const request = new AbortController()
      problemsRequestRef.current = request
      setCheckingProblems(true)
      return readMcpServerProblems(host, {
        ...(ids ? { ids } : {}),
        signal: request.signal
      })
        .then((found) => {
          if (mountedRef.current && problemsRequestRef.current === request) {
            problemsRequestRef.current = null
            setState((prev) => {
              const base = prev.hostId === hostId ? prev : emptyState(hostId)
              const disabledIds = new Set(
                (base.list?.servers ?? []).filter((server) => server.disabled).map((s) => s.id)
              )
              if (!ids) {
                const enabledFound = Object.fromEntries(
                  Object.entries(found).filter(([id]) => !disabledIds.has(id))
                )
                return { ...base, hostId, problems: enabledFound }
              }
              const nextProblems = { ...base.problems }
              for (const id of ids) {
                if (found[id] && !disabledIds.has(id)) {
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
          if (mountedRef.current && problemsRequestRef.current === request) {
            problemsRequestRef.current = null
          }
          if (mountedRef.current && problemsRequestRef.current === null) {
            setCheckingProblems(false)
          }
        })
    },
    [cancelActiveProblemsCheck, host, hostId]
  )

  const forgetProblem = useCallback(
    (id: string) => {
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
      setState((prev) => {
        if (prev.hostId !== hostId || !prev.problems[id]) {
          return prev
        }
        const problems = { ...prev.problems }
        delete problems[id]
        return { ...prev, problems }
      })
    },
    [cancelActiveProblemsCheck, hostId]
  )

  const applyServerEnabled = useCallback(
    (id: string, enabled: boolean) => {
      setState((prev) => applyServerEnabledState(prev, hostId, id, enabled))
    },
    [hostId]
  )

  const refresh = useCallback(() => {
    setRefreshing(true)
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
    const stopChanged = onMcpServersChanged(reload, hostId)
    if (host.kind !== 'environment') {
      return stopChanged
    }
    const stopContact = subscribeRuntimeHostContactRegained(host.environmentId, reload)
    return () => {
      stopChanged()
      stopContact()
    }
  }, [host, hostId, reload])

  useEffect(() => {
    if (!withChecks) {
      return
    }
    void checkProblems()
    return () => {
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
    }
  }, [cancelActiveProblemsCheck, checkProblems, withChecks])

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
    checkProblems,
    forgetProblem,
    applyServerEnabled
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
