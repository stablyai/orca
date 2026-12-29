import React from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { ProjectMember } from '#shared/project/project-types'
import {
  isWslDistroStoppedRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { BaseRefDefaultResult, BaseRefSearchResult, Repo } from '#shared/repository/repo-types'
import {
  getRuntimeRepoBaseRefDefault,
  searchRuntimeRepoBaseRefDetails
} from '@/runtime/source-control/references/runtime-repo-client'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import { useRepoMap } from '@/store/repos/use-repository-catalog'

const SEARCH_LIMIT = 30
const SEARCH_DEBOUNCE_MS = 150

export type RefusedWslDistro = { distro: string; state: 'stopped' | 'unverifiable' }

function wslRefusalOf(error: unknown): RefusedWslDistro | null {
  const distro = wslNotRunningRefusalDistro(error)
  return distro
    ? { distro, state: isWslDistroStoppedRefusal(error) ? 'stopped' : 'unverifiable' }
    : null
}

function withKnownSpelling(
  next: RefusedWslDistro,
  current: RefusedWslDistro | null
): RefusedWslDistro {
  return current?.distro.toLowerCase() === next.distro
    ? { distro: current.distro, state: next.state }
    : next
}

/** Degrades cleanly to plain text input when a legacy host or bridge lacks the query channel. */
function isUnsupportedBaseRefQueryError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
  const message = error instanceof Error ? error.message : String(error ?? '')
  return (
    code === 'method_not_found' ||
    code === 'METHOD_NOT_FOUND' ||
    /no handler registered|method[_\s]+not[_\s]+found|unknown method|not supported|unsupported/i.test(
      message
    )
  )
}

function findMatchedRepo(
  repoMap: Map<string, Repo>,
  member: ProjectMember,
  executionHostId: ExecutionHostId | null | undefined
): Repo | undefined {
  if (member.repoId) {
    const byId = repoMap.get(member.repoId)
    if (byId && (!executionHostId || getRepoExecutionHostId(byId) === executionHostId)) {
      return byId
    }
  }
  if (!member.sourcePath) {
    return undefined
  }
  const targetPath = normalizeRuntimePathForComparison(member.sourcePath)
  for (const candidate of repoMap.values()) {
    if (executionHostId && getRepoExecutionHostId(candidate) !== executionHostId) {
      continue
    }
    if (normalizeRuntimePathForComparison(candidate.path) === targetPath) {
      return candidate
    }
  }
  return undefined
}

function fetchMemberBaseRefDefault(args: {
  matchedRepo: Repo | undefined
  queryHostId: ExecutionHostId | undefined
  projectId: string
  memberId: string
  wakeWslDistro: boolean
}): Promise<BaseRefDefaultResult> {
  const { matchedRepo, queryHostId, projectId, memberId, wakeWslDistro } = args
  if (matchedRepo && queryHostId) {
    return getRuntimeRepoBaseRefDefault(queryHostId, matchedRepo.id, { wakeWslDistro })
  }
  return window.api.projects.getMemberBaseRefDefault({
    projectId,
    memberId,
    hostId: queryHostId ?? LOCAL_EXECUTION_HOST_ID,
    ...(wakeWslDistro ? { wakeWslDistro: true } : {})
  })
}

function fetchMemberBaseRefDetails(args: {
  matchedRepo: Repo | undefined
  queryHostId: ExecutionHostId | undefined
  projectId: string
  memberId: string
  query: string
  wakeWslDistro: boolean
}): Promise<BaseRefSearchResult[]> {
  const { matchedRepo, queryHostId, projectId, memberId, query, wakeWslDistro } = args
  if (matchedRepo && queryHostId) {
    return searchRuntimeRepoBaseRefDetails(queryHostId, matchedRepo.id, query, SEARCH_LIMIT, {
      wakeWslDistro
    })
  }
  return window.api.projects.searchMemberBaseRefDetails({
    projectId,
    memberId,
    query,
    limit: SEARCH_LIMIT,
    hostId: queryHostId ?? LOCAL_EXECUTION_HOST_ID,
    ...(wakeWslDistro ? { wakeWslDistro: true } : {})
  })
}

function canQueryMemberBranches(
  isVm: boolean,
  matchedRepo: Repo | undefined,
  queryHostId: ExecutionHostId | undefined
): boolean {
  if (isVm) {
    return false
  }
  const parsedHost = queryHostId ? parseRoutableExecutionHostId(queryHostId) : null
  if (parsedHost?.kind === 'ssh') {
    return false
  }
  if (matchedRepo && queryHostId) {
    return parsedHost?.kind === 'local' || parsedHost?.kind === 'runtime'
  }
  const hasMemberIpc =
    typeof window.api?.projects?.getMemberBaseRefDefault === 'function' &&
    typeof window.api?.projects?.searchMemberBaseRefDetails === 'function'
  return (!parsedHost || parsedHost.kind === 'local') && hasMemberIpc
}

export function useMemberBaseRefPickerRefs(args: {
  projectId: string
  member: ProjectMember
  executionHostId?: ExecutionHostId | null
  isVm: boolean
  disabled: boolean
  open: boolean
  query: string
  hasConfiguredDefault: boolean
}): {
  matchedRepo: Repo | undefined
  canQueryBranches: boolean
  defaultBaseRef: string | null
  searchResults: BaseRefSearchResult[]
  isSearching: boolean
  refusedWslDistro: RefusedWslDistro | null
  fallbackToInput: boolean
  retryStartingWslDistro: () => void
} {
  const { projectId, member, executionHostId, isVm, disabled, open, query, hasConfiguredDefault } =
    args
  const repoMap = useRepoMap()
  const [defaultBaseRef, setDefaultBaseRef] = React.useState<string | null>(null)
  const [searchResults, setSearchResults] = React.useState<BaseRefSearchResult[]>([])
  const [isSearching, setIsSearching] = React.useState(false)
  const [refusedWslDistro, setRefusedWslDistro] = React.useState<RefusedWslDistro | null>(null)
  const [fallbackToInput, setFallbackToInput] = React.useState(false)
  const [wakeSeq, setWakeSeq] = React.useState(0)
  const wakeSeqRef = React.useRef(0)
  const pendingWake = React.useRef<{ defaultRef: number | null; search: number | null }>({
    defaultRef: null,
    search: null
  })

  const matchedRepo = React.useMemo(
    () => findMatchedRepo(repoMap, member, executionHostId),
    [repoMap, member, executionHostId]
  )
  const queryHostId = matchedRepo
    ? getRepoExecutionHostId(matchedRepo)
    : (executionHostId ?? undefined)
  const canQueryBranches = canQueryMemberBranches(isVm, matchedRepo, queryHostId)
  const hasExplicitDefault = hasConfiguredDefault || Boolean(matchedRepo?.worktreeBaseRef)

  React.useEffect(() => {
    if (!canQueryBranches || fallbackToInput || hasExplicitDefault) {
      pendingWake.current.defaultRef = null
      setDefaultBaseRef(null)
      return
    }
    let stale = false
    const wakeWslDistro = pendingWake.current.defaultRef !== null
    pendingWake.current.defaultRef = null
    setDefaultBaseRef(null)
    void fetchMemberBaseRefDefault({
      matchedRepo,
      queryHostId,
      projectId,
      memberId: member.id,
      wakeWslDistro
    })
      .then((result) => {
        if (stale) {
          return
        }
        if (result.refusedWslDistro) {
          setRefusedWslDistro({
            distro: result.refusedWslDistro,
            state: result.refusedWslDistroState ?? 'stopped'
          })
          return
        }
        setRefusedWslDistro(null)
        setDefaultBaseRef(result.defaultBaseRef)
      })
      .catch((error: unknown) => {
        if (stale) {
          return
        }
        const refusal = wslRefusalOf(error)
        if (refusal) {
          setRefusedWslDistro(refusal)
        } else if (isUnsupportedBaseRefQueryError(error)) {
          setFallbackToInput(true)
        } else {
          setDefaultBaseRef(null)
        }
      })
    return () => {
      stale = true
    }
  }, [
    canQueryBranches,
    fallbackToInput,
    hasExplicitDefault,
    matchedRepo,
    member.id,
    projectId,
    queryHostId,
    wakeSeq
  ])

  React.useEffect(() => {
    const trimmedQuery = query.trim()
    const ownsWake = (): boolean =>
      pendingWake.current.search !== null && pendingWake.current.search <= wakeSeq
    if (
      !canQueryBranches ||
      fallbackToInput ||
      disabled ||
      !open ||
      !isRuntimeRepoRefSearchQueryWithinLimit(query)
    ) {
      if (ownsWake()) {
        pendingWake.current.search = null
      }
      setSearchResults([])
      setIsSearching(false)
      return
    }
    let stale = false
    let dispatched = false
    setIsSearching(true)
    const timer = window.setTimeout(() => {
      dispatched = true
      const wakeWslDistro = ownsWake()
      if (wakeWslDistro) {
        pendingWake.current.search = null
      }
      void fetchMemberBaseRefDetails({
        matchedRepo,
        queryHostId,
        projectId,
        memberId: member.id,
        query: trimmedQuery,
        wakeWslDistro
      })
        .then((results) => {
          if (stale) {
            return
          }
          setRefusedWslDistro(null)
          setSearchResults(results)
        })
        .catch((error: unknown) => {
          if (stale) {
            return
          }
          const refusal = wslRefusalOf(error)
          if (refusal) {
            setRefusedWslDistro((current) => withKnownSpelling(refusal, current))
            setSearchResults([])
          } else if (!trimmedQuery && isUnsupportedBaseRefQueryError(error)) {
            setFallbackToInput(true)
          } else {
            setSearchResults([])
          }
        })
        .finally(() => {
          if (!stale) {
            setIsSearching(false)
          }
        })
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      stale = true
      window.clearTimeout(timer)
      if (!dispatched && ownsWake()) {
        pendingWake.current.search = null
      }
    }
  }, [
    canQueryBranches,
    disabled,
    fallbackToInput,
    matchedRepo,
    member.id,
    open,
    projectId,
    query,
    queryHostId,
    wakeSeq
  ])

  const retryStartingWslDistro = React.useCallback(() => {
    const next = wakeSeqRef.current + 1
    wakeSeqRef.current = next
    pendingWake.current = { defaultRef: next, search: next }
    setRefusedWslDistro(null)
    setWakeSeq(next)
  }, [])

  return {
    matchedRepo,
    canQueryBranches,
    defaultBaseRef,
    searchResults,
    isSearching,
    refusedWslDistro,
    fallbackToInput,
    retryStartingWslDistro
  }
}
