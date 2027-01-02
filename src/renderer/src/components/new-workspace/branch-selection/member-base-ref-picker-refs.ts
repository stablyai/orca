import React from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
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
import { getRepoRowsBehindMap } from '@/store/repos/repository-catalog-index'
import { useRepoMap } from '@/store/repos/use-repository-catalog'

const SEARCH_LIMIT = 30
const SEARCH_DEBOUNCE_MS = 150
const EMPTY_SEARCH_RESULTS: BaseRefSearchResult[] = []

export type RefusedWslDistro = { distro: string; state: 'stopped' | 'unverifiable' }

type MemberQueryTarget = {
  matchedRepo: Repo | undefined
  matchedByRepoId: boolean
  queryHostId: ExecutionHostId | undefined
  canQueryBranches: boolean
}

type KeyedValue<T> = { key: string; value: T }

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
  if (isRefusedByHost(error)) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /no handler registered|unknown method|not supported|unsupported/i.test(message)
}

function noQueryTarget(queryHostId?: ExecutionHostId): MemberQueryTarget {
  return {
    matchedRepo: undefined,
    matchedByRepoId: false,
    queryHostId,
    canQueryBranches: false
  }
}

function resolveMemberQueryTarget(
  repoMap: Map<string, Repo>,
  member: ProjectMember,
  executionHostId: ExecutionHostId | null | undefined,
  isVm: boolean
): MemberQueryTarget {
  if (isVm) {
    return noQueryTarget()
  }
  const targetHostId = executionHostId ?? undefined
  // Resolve across all host-qualified rows behind repoMap before rejecting an incompatible binding.
  if (member.repoId) {
    const rows = getRepoRowsBehindMap(repoMap, member.repoId)
    if (rows.length > 0) {
      const compatible = targetHostId
        ? rows.find((row) => getRepoExecutionHostId(row) === targetHostId)
        : rows[0]
      if (!compatible) {
        return noQueryTarget(targetHostId)
      }
      const repoHost = getRepoExecutionHostId(compatible)
      const parsed = parseRoutableExecutionHostId(repoHost)
      return {
        matchedRepo: compatible,
        matchedByRepoId: true,
        queryHostId: repoHost,
        canQueryBranches: parsed?.kind === 'local' || parsed?.kind === 'runtime'
      }
    }
  }
  // Enforce disk-only member host ownership before matching a local repo by path.
  const effectiveSourceHost = member.sourceHostId ?? LOCAL_EXECUTION_HOST_ID
  if (targetHostId && effectiveSourceHost !== targetHostId) {
    return noQueryTarget(targetHostId)
  }
  const resolvedHostId = targetHostId ?? effectiveSourceHost
  const parsedHost = parseRoutableExecutionHostId(resolvedHostId)
  if (parsedHost?.kind === 'ssh') {
    return noQueryTarget(resolvedHostId)
  }
  if (member.sourcePath) {
    const targetPath = normalizeRuntimePathForComparison(member.sourcePath)
    for (const candidate of repoMap.values()) {
      if (getRepoExecutionHostId(candidate) !== resolvedHostId) {
        continue
      }
      if (normalizeRuntimePathForComparison(candidate.path) === targetPath) {
        return {
          matchedRepo: candidate,
          matchedByRepoId: false,
          queryHostId: resolvedHostId,
          canQueryBranches: parsedHost?.kind === 'local' || parsedHost?.kind === 'runtime'
        }
      }
    }
  }
  const hasMemberIpc =
    typeof window.api?.projects?.getMemberBaseRefDefault === 'function' &&
    typeof window.api?.projects?.searchMemberBaseRefDetails === 'function'
  return {
    matchedRepo: undefined,
    matchedByRepoId: false,
    queryHostId: resolvedHostId,
    canQueryBranches: parsedHost?.kind === 'local' && hasMemberIpc
  }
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

function useMemberDefaultBaseRef(args: {
  enabled: boolean
  matchedRepo: Repo | undefined
  queryHostId: ExecutionHostId | undefined
  projectId: string
  memberId: string
  memberBindingKey: string
  wakeSeq: number
  consumeDefaultWake: () => boolean
  clearDefaultWake: () => void
  onRefusal: (refusal: RefusedWslDistro | null) => void
  onUnsupported: () => void
}): string | null {
  const {
    enabled,
    matchedRepo,
    queryHostId,
    projectId,
    memberId,
    memberBindingKey,
    wakeSeq,
    consumeDefaultWake,
    clearDefaultWake,
    onRefusal,
    onUnsupported
  } = args
  const [defaultState, setDefaultState] = React.useState<KeyedValue<string | null>>({
    key: memberBindingKey,
    value: null
  })

  React.useEffect(() => {
    if (!enabled) {
      clearDefaultWake()
      return
    }
    let stale = false
    const wakeWslDistro = consumeDefaultWake()
    void fetchMemberBaseRefDefault({
      matchedRepo,
      queryHostId,
      projectId,
      memberId,
      wakeWslDistro
    })
      .then((result) => {
        if (stale) {
          return
        }
        if (result.refusedWslDistro) {
          onRefusal({
            distro: result.refusedWslDistro,
            state: result.refusedWslDistroState ?? 'stopped'
          })
          return
        }
        onRefusal(null)
        setDefaultState({ key: memberBindingKey, value: result.defaultBaseRef })
      })
      .catch((error: unknown) => {
        if (stale) {
          return
        }
        const refusal = wslRefusalOf(error)
        if (refusal) {
          onRefusal(refusal)
        } else if (isUnsupportedBaseRefQueryError(error)) {
          onUnsupported()
        } else {
          setDefaultState({ key: memberBindingKey, value: null })
        }
      })
    return () => {
      stale = true
    }
  }, [
    clearDefaultWake,
    consumeDefaultWake,
    enabled,
    matchedRepo,
    memberBindingKey,
    memberId,
    onRefusal,
    onUnsupported,
    projectId,
    queryHostId,
    wakeSeq
  ])

  return enabled && defaultState.key === memberBindingKey ? defaultState.value : null
}

function useMemberBranchSearch(args: {
  active: boolean
  matchedRepo: Repo | undefined
  queryHostId: ExecutionHostId | undefined
  projectId: string
  memberId: string
  memberBindingKey: string
  query: string
  wakeSeq: number
  consumeSearchWake: (seq: number) => boolean
  onRefusal: (refusal: RefusedWslDistro | null) => void
  onUnsupported: () => void
}): { searchResults: BaseRefSearchResult[]; isSearching: boolean } {
  const {
    active,
    matchedRepo,
    queryHostId,
    projectId,
    memberId,
    memberBindingKey,
    query,
    wakeSeq,
    consumeSearchWake,
    onRefusal,
    onUnsupported
  } = args
  const trimmedQuery = query.trim()
  const searchKey = `${memberBindingKey}\0${trimmedQuery}\0${wakeSeq}`
  const [searchState, setSearchState] = React.useState<KeyedValue<BaseRefSearchResult[]>>({
    key: '',
    value: EMPTY_SEARCH_RESULTS
  })

  React.useEffect(() => {
    if (!active) {
      return
    }
    let stale = false
    const timer = window.setTimeout(() => {
      const wakeWslDistro = consumeSearchWake(wakeSeq)
      void fetchMemberBaseRefDetails({
        matchedRepo,
        queryHostId,
        projectId,
        memberId,
        query: trimmedQuery,
        wakeWslDistro
      })
        .then((results) => {
          if (stale) {
            return
          }
          onRefusal(null)
          setSearchState({ key: searchKey, value: results })
        })
        .catch((error: unknown) => {
          if (stale) {
            return
          }
          const refusal = wslRefusalOf(error)
          if (refusal) {
            onRefusal(refusal)
            setSearchState({ key: searchKey, value: EMPTY_SEARCH_RESULTS })
          } else if (!trimmedQuery && isUnsupportedBaseRefQueryError(error)) {
            onUnsupported()
          } else {
            setSearchState({ key: searchKey, value: EMPTY_SEARCH_RESULTS })
          }
        })
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [
    active,
    consumeSearchWake,
    matchedRepo,
    memberId,
    onRefusal,
    onUnsupported,
    projectId,
    queryHostId,
    searchKey,
    trimmedQuery,
    wakeSeq
  ])

  const matchesBinding = searchState.key.startsWith(`${memberBindingKey}\0`)
  return {
    searchResults: active && matchesBinding ? searchState.value : EMPTY_SEARCH_RESULTS,
    isSearching: active && searchState.key !== searchKey
  }
}

export function useMemberBaseRefPickerRefs(args: {
  projectId: string
  member: ProjectMember
  executionHostId?: ExecutionHostId | null
  isAnchor: boolean
  isVm: boolean
  disabled: boolean
  open: boolean
  query: string
  hasConfiguredDefault: boolean
}): {
  matchedRepo: Repo | undefined
  matchedByRepoId: boolean
  canQueryBranches: boolean
  defaultBaseRef: string | null
  searchResults: BaseRefSearchResult[]
  isSearching: boolean
  refusedWslDistro: RefusedWslDistro | null
  fallbackToInput: boolean
  retryStartingWslDistro: () => void
} {
  const {
    projectId,
    member,
    executionHostId,
    isAnchor,
    isVm,
    disabled,
    open,
    query,
    hasConfiguredDefault
  } = args
  const repoMap = useRepoMap()
  const { matchedRepo, matchedByRepoId, queryHostId, canQueryBranches } = React.useMemo(
    () => resolveMemberQueryTarget(repoMap, member, executionHostId, isVm),
    [repoMap, member, executionHostId, isVm]
  )
  // Bind fetched state to the backing repo/path/host so projects:update drops stale results immediately.
  const memberBindingKey = `${projectId}\0${member.id}\0${member.repoId ?? ''}\0${member.sourcePath ?? ''}\0${member.sourceHostId ?? ''}\0${queryHostId ?? ''}`
  const [refusalState, setRefusalState] = React.useState<KeyedValue<RefusedWslDistro | null>>({
    key: memberBindingKey,
    value: null
  })
  const [fallbackState, setFallbackState] = React.useState<KeyedValue<boolean>>({
    key: memberBindingKey,
    value: false
  })
  const [wakeSeq, setWakeSeq] = React.useState(0)
  const wakeSeqRef = React.useRef(0)
  const pendingWake = React.useRef<{ defaultRef: number | null; search: number | null }>({
    defaultRef: null,
    search: null
  })

  const fallbackToInput = fallbackState.key === memberBindingKey && fallbackState.value
  // Only the anchor repo falls back to worktreeBaseRef / probed repo default on empty override.
  const shouldProbeDefault =
    canQueryBranches &&
    !fallbackToInput &&
    isAnchor &&
    !hasConfiguredDefault &&
    !matchedRepo?.worktreeBaseRef
  const searchActive =
    canQueryBranches &&
    !fallbackToInput &&
    !disabled &&
    open &&
    isRuntimeRepoRefSearchQueryWithinLimit(query)

  React.useEffect(() => {
    pendingWake.current = { defaultRef: null, search: null }
  }, [memberBindingKey])

  React.useEffect(() => {
    if (!open || disabled || !canQueryBranches || fallbackToInput) {
      pendingWake.current.search = null
    }
  }, [open, disabled, canQueryBranches, fallbackToInput])

  const handleRefusal = React.useCallback(
    (refusal: RefusedWslDistro | null) => {
      setRefusalState((current) => ({
        key: memberBindingKey,
        value: refusal
          ? withKnownSpelling(refusal, current.key === memberBindingKey ? current.value : null)
          : null
      }))
    },
    [memberBindingKey]
  )

  const handleUnsupported = React.useCallback(() => {
    setFallbackState({ key: memberBindingKey, value: true })
  }, [memberBindingKey])

  const clearDefaultWake = React.useCallback(() => {
    pendingWake.current.defaultRef = null
  }, [])

  const consumeDefaultWake = React.useCallback(() => {
    const wake = pendingWake.current.defaultRef !== null
    pendingWake.current.defaultRef = null
    return wake
  }, [])

  const consumeSearchWake = React.useCallback((seq: number) => {
    const wake = pendingWake.current.search !== null && pendingWake.current.search <= seq
    if (wake) {
      pendingWake.current.search = null
    }
    return wake
  }, [])

  const defaultBaseRef = useMemberDefaultBaseRef({
    enabled: shouldProbeDefault,
    matchedRepo,
    queryHostId,
    projectId,
    memberId: member.id,
    memberBindingKey,
    wakeSeq,
    consumeDefaultWake,
    clearDefaultWake,
    onRefusal: handleRefusal,
    onUnsupported: handleUnsupported
  })

  const { searchResults, isSearching } = useMemberBranchSearch({
    active: searchActive,
    matchedRepo,
    queryHostId,
    projectId,
    memberId: member.id,
    memberBindingKey,
    query,
    wakeSeq,
    consumeSearchWake,
    onRefusal: handleRefusal,
    onUnsupported: handleUnsupported
  })

  const retryStartingWslDistro = React.useCallback(() => {
    const next = wakeSeqRef.current + 1
    wakeSeqRef.current = next
    pendingWake.current = { defaultRef: next, search: next }
    setRefusalState({ key: memberBindingKey, value: null })
    setWakeSeq(next)
  }, [memberBindingKey])

  return {
    matchedRepo,
    matchedByRepoId,
    canQueryBranches,
    defaultBaseRef,
    searchResults,
    isSearching,
    refusedWslDistro: refusalState.key === memberBindingKey ? refusalState.value : null,
    fallbackToInput,
    retryStartingWslDistro
  }
}
