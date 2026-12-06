import { useEffect, useMemo, useRef, useState } from 'react'
import {
  linearTeamLabels,
  linearTeamMembers,
  linearTeamStates
} from '@/runtime/linear/runtime-linear-project-client'
import { getLinearRuntimeTarget } from '@/runtime/linear/runtime-linear-client'
import type { RowLessSource as RuntimeLinearSettings } from '@/runtime/hosts/selection/default-creation-host'
import type {
  LinearLabel,
  LinearMember,
  LinearWorkflowState
} from '../../../../../shared/linear/workspace-types'
import { unionLinearMetadataById } from '../../../components/task-page/linear/filters/linear-issue-attribute-filter-team-ids'
import {
  clearMetadataRequestStore,
  createMetadataRequestStore,
  getFreshMetadata,
  loadMetadata,
  type MetadataRequestStore
} from '../metadata/metadata-request-cache'
import { useMetadataListRequest, type MetadataListState } from '../metadata/useMetadataListRequest'

const linearStateStore = createMetadataRequestStore<LinearWorkflowState[]>()
const linearLabelStore = createMetadataRequestStore<LinearLabel[]>()
const linearMemberStore = createMetadataRequestStore<LinearMember[]>()

// Why: an omitted source has always meant this computer.
const THIS_COMPUTER: RuntimeLinearSettings = { kind: 'local' }

function linearMetadataCacheKey(
  teamId: string,
  settings: RuntimeLinearSettings | undefined,
  workspaceId?: string | null
): string {
  const target = getLinearRuntimeTarget(settings ?? THIS_COMPUTER)
  const workspaceKey = workspaceId ?? 'selected'
  return target.kind === 'environment'
    ? `runtime:${target.environmentId}:${workspaceKey}:${teamId}`
    : `${workspaceKey}:${teamId}`
}

export function clearLinearMetadataCache(): void {
  clearMetadataRequestStore(linearStateStore)
  clearMetadataRequestStore(linearLabelStore)
  clearMetadataRequestStore(linearMemberStore)
}

export function useTeamStates(
  teamId: string | null,
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearWorkflowState> {
  const selectedTeamId = teamId ?? ''
  return useMetadataListRequest({
    cacheKey: selectedTeamId ? linearMetadataCacheKey(selectedTeamId, settings, workspaceId) : null,
    store: linearStateStore,
    load: () => loadTeamStates(settings, selectedTeamId, workspaceId),
    errorFallback: 'Failed to load states'
  })
}

export function useTeamLabels(
  teamId: string | null,
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearLabel> {
  const selectedTeamId = teamId ?? ''
  return useMetadataListRequest({
    cacheKey: selectedTeamId ? linearMetadataCacheKey(selectedTeamId, settings, workspaceId) : null,
    store: linearLabelStore,
    load: () => loadTeamLabels(settings, selectedTeamId, workspaceId),
    errorFallback: 'Failed to load labels'
  })
}

export function useTeamMembers(
  teamId: string | null,
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearMember> {
  const selectedTeamId = teamId ?? ''
  return useMetadataListRequest({
    cacheKey: selectedTeamId ? linearMetadataCacheKey(selectedTeamId, settings, workspaceId) : null,
    store: linearMemberStore,
    load: () => loadTeamMembers(settings, selectedTeamId, workspaceId),
    errorFallback: 'Failed to load members'
  })
}

function useTeamsMetadataList<T extends { id: string }>(
  teamIds: readonly string[],
  settings: RuntimeLinearSettings | undefined,
  workspaceId: string | null | undefined,
  store: MetadataRequestStore<T[]>,
  loadTeam: (
    settings: RuntimeLinearSettings | undefined,
    teamId: string,
    workspaceId: string | null | undefined
  ) => Promise<T[]>,
  errorFallback: string
): MetadataListState<T> {
  const [state, setState] = useState<MetadataListState<T> & { stateKey: string | null }>({
    data: [],
    loading: false,
    error: null,
    stateKey: null
  })
  const activeKeyRef = useRef<string | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  // Why: parents often pass a fresh teamIds array each render; key on joined ids.
  const teamIdsKey = teamIds.filter((id) => id.trim().length > 0).join('\0')
  const stableTeamIds = useMemo(
    () => [...new Set(teamIdsKey.length === 0 ? [] : teamIdsKey.split('\0'))],
    [teamIdsKey]
  )

  const requestKey =
    stableTeamIds.length === 0
      ? null
      : stableTeamIds
          .map((teamId) => linearMetadataCacheKey(teamId, settings, workspaceId))
          .join('|')

  useEffect(() => {
    if (!requestKey || stableTeamIds.length === 0) {
      activeKeyRef.current = null
      setState({ data: [], loading: false, error: null, stateKey: null })
      return
    }

    activeKeyRef.current = requestKey
    const batchSettings = settingsRef.current
    const cachedGroups = stableTeamIds.map(
      (teamId) =>
        getFreshMetadata(store, linearMetadataCacheKey(teamId, batchSettings, workspaceId))?.data
    )
    if (cachedGroups.every((group): group is T[] => group !== undefined)) {
      setState({
        data: unionLinearMetadataById(cachedGroups),
        loading: false,
        error: null,
        stateKey: requestKey
      })
      return
    }

    setState((s) => ({
      ...s,
      data: s.data.length ? ([] as typeof s.data) : s.data,
      loading: true,
      error: null,
      stateKey: requestKey
    }))

    const runBounded = async (): Promise<T[][]> => {
      const results: T[][] = Array.from({ length: stableTeamIds.length })
      let nextIndex = 0
      const workerCount = Math.min(3, stableTeamIds.length)
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (nextIndex < stableTeamIds.length) {
            const index = nextIndex
            nextIndex += 1
            const teamId = stableTeamIds[index]
            const cacheKey = linearMetadataCacheKey(teamId, batchSettings, workspaceId)
            results[index] = await loadMetadata(store, cacheKey, () =>
              loadTeam(batchSettings, teamId, workspaceId)
            )
          }
        })
      )
      return results
    }

    void runBounded()
      .then((groups) => {
        if (activeKeyRef.current !== requestKey) {
          return
        }
        setState({
          data: unionLinearMetadataById(groups),
          loading: false,
          error: null,
          stateKey: requestKey
        })
      })
      .catch((err) => {
        if (activeKeyRef.current !== requestKey) {
          return
        }
        activeKeyRef.current = null
        setState((s) => ({
          ...s,
          loading: false,
          error: err instanceof Error ? err.message : errorFallback
        }))
      })
  }, [requestKey, stableTeamIds, workspaceId, store, loadTeam, errorFallback])

  // Until the effect runs, state belongs to the previous team set; report it as loading so the prune cannot use it.
  if (state.stateKey !== requestKey) {
    return { data: [], loading: requestKey !== null, error: null }
  }
  return state
}

const loadTeamStates = (
  settings: RuntimeLinearSettings | undefined,
  teamId: string,
  workspaceId: string | null | undefined
): Promise<LinearWorkflowState[]> =>
  linearTeamStates(settings ?? THIS_COMPUTER, teamId, workspaceId)

const loadTeamLabels = (
  settings: RuntimeLinearSettings | undefined,
  teamId: string,
  workspaceId: string | null | undefined
): Promise<LinearLabel[]> => linearTeamLabels(settings ?? THIS_COMPUTER, teamId, workspaceId)

const loadTeamMembers = (
  settings: RuntimeLinearSettings | undefined,
  teamId: string,
  workspaceId: string | null | undefined
): Promise<LinearMember[]> => linearTeamMembers(settings ?? THIS_COMPUTER, teamId, workspaceId)

export function useTeamsStates(
  teamIds: readonly string[],
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearWorkflowState> {
  return useTeamsMetadataList(
    teamIds,
    settings,
    workspaceId,
    linearStateStore,
    loadTeamStates,
    'Failed to load states'
  )
}

export function useTeamsLabels(
  teamIds: readonly string[],
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearLabel> {
  return useTeamsMetadataList(
    teamIds,
    settings,
    workspaceId,
    linearLabelStore,
    loadTeamLabels,
    'Failed to load labels'
  )
}

export function useTeamsMembers(
  teamIds: readonly string[],
  settings?: RuntimeLinearSettings,
  workspaceId?: string | null
): MetadataListState<LinearMember> {
  return useTeamsMetadataList(
    teamIds,
    settings,
    workspaceId,
    linearMemberStore,
    loadTeamMembers,
    'Failed to load members'
  )
}
