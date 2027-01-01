import type { TaskPageGroups } from '../../task-page-groups'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  mutateJiraSavedFilters,
  readJiraSavedFilterState
} from '@/runtime/jira/runtime-jira-saved-filter-state'
import type {
  JiraSavedFilterMutation,
  JiraSavedFilter,
  JiraSavedFilterState
} from '#shared/jira/jira-saved-filters'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

const EMPTY_SAVED_FILTER_STATE: JiraSavedFilterState = { filters: [], activeFilterId: null }

type JiraSavedFilterOwner = { ownerKey: string; enabled: boolean }
type JiraSavedFilterLifetime = {
  owner: JiraSavedFilterOwner
  pending: boolean
  reading: boolean
  clearSelectionAfterRead: boolean
  state: JiraSavedFilterState | null
}

function useJiraSavedFilterLifetime(owner: JiraSavedFilterOwner) {
  const lifetimeRef = useRef<JiraSavedFilterLifetime | null>(null)
  useLayoutEffect(() => {
    if (!owner.enabled) {
      return
    }
    const lifetime: JiraSavedFilterLifetime = {
      owner,
      pending: false,
      reading: true,
      clearSelectionAfterRead: false,
      state: null
    }
    lifetimeRef.current = lifetime
    return () => {
      if (lifetimeRef.current === lifetime) {
        lifetimeRef.current = null
      }
    }
  }, [owner])
  return lifetimeRef
}

export function useTaskPageJiraSavedFilters(
  groups: Pick<TaskPageGroups, 'sourceState' | 'sourceHosts' | 'resumeState'>,
  jiraHasWorkspace: boolean,
  setQuery: (jql: string) => void
) {
  const t = useTranslate()
  const ownerKey =
    groups.sourceHosts.jiraTaskSourceContext?.hostId ??
    groups.sourceHosts.accountBackedTaskSourceHostId
  const target = useMemo(() => ipcOrRuntimeTargetForHostId(ownerKey), [ownerKey])
  const [snapshot, setSnapshot] = useState<{
    owner: JiraSavedFilterOwner | null
    state: JiraSavedFilterState
  }>({
    owner: null,
    state: EMPTY_SAVED_FILTER_STATE
  })
  const [loading, setLoading] = useState(true)
  const [pendingLifetime, setPendingLifetime] = useState<JiraSavedFilterLifetime | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const loadedOwnerRef = useRef<string | null>(null)
  const enabled = groups.resumeState.taskResumeApplied && groups.sourceState.taskSource === 'jira'
  const owner = useMemo(() => ({ ownerKey, enabled }), [ownerKey, enabled])
  const lifetimeRef = useJiraSavedFilterLifetime(owner)
  const pending = pendingLifetime?.owner === owner
  const state = snapshot.owner === owner ? snapshot.state : EMPTY_SAVED_FILTER_STATE
  const jiraActiveSavedFilterId = jiraHasWorkspace ? null : state.activeFilterId
  const isWorkspaceView = useEffectEvent(() => jiraHasWorkspace)
  const ready = target !== null && snapshot.owner === owner
  useEffect(() => {
    const lifetime = lifetimeRef.current
    if (!lifetime || lifetime.owner !== owner) {
      return
    }
    let cancelled = false
    let clearingSelection = false
    const isCurrent = () => !cancelled && lifetimeRef.current === lifetime
    const changedHost = loadedOwnerRef.current !== null && loadedOwnerRef.current !== ownerKey
    lifetime.reading = true
    if (changedHost && !lifetime.clearSelectionAfterRead && !isWorkspaceView()) {
      setQuery('')
    }
    setLoading(true)
    setError(null)
    const load = async (): Promise<void> => {
      try {
        if (!target) {
          return
        }
        const next = await readJiraSavedFilterState(target)
        if (!isCurrent()) {
          return
        }
        lifetime.state = next
        loadedOwnerRef.current = ownerKey
        if (lifetime.clearSelectionAfterRead && next.activeFilterId !== null) {
          // The manual search can load while the host clears its old selection.
          clearingSelection = true
          lifetime.pending = true
          setPendingLifetime(lifetime)
          setSnapshot({ owner, state: { ...next, activeFilterId: null } })
          setLoading(false)
          // On failure the clear stays recorded, so the next search edit retries it.
          const cleared = await mutateJiraSavedFilters(target, { kind: 'select', id: null }).catch(
            (reason: unknown) => {
              if (isCurrent()) {
                setError(
                  readIpcErrorDetail(reason) ??
                    translate('jira.savedFilters.saveFailed', 'Could not save Jira filters.')
                )
              }
              return null
            }
          )
          if (!isCurrent() || !cleared) {
            return
          }
          lifetime.state = cleared
          setSnapshot({ owner, state: cleared })
        } else {
          setSnapshot({ owner, state: next })
          if (!lifetime.clearSelectionAfterRead && !isWorkspaceView()) {
            const active = next.filters.find((filter) => filter.id === next.activeFilterId)
            if (active) {
              setQuery(active.jql)
            } else if (changedHost) {
              setQuery('')
            }
          }
        }
        lifetime.clearSelectionAfterRead = false
      } catch (reason) {
        if (isCurrent()) {
          setError(
            readIpcErrorDetail(reason) ??
              translate('jira.savedFilters.loadFailed', 'Could not load saved Jira filters.')
          )
        }
      } finally {
        if (isCurrent()) {
          if (clearingSelection) {
            lifetime.pending = false
            setPendingLifetime(null)
          }
          lifetime.reading = false
          setLoading(false)
        }
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [lifetimeRef, owner, ownerKey, target, refresh, setQuery])

  const mutate = async (mutation: JiraSavedFilterMutation): Promise<boolean> => {
    const lifetime = lifetimeRef.current
    if (
      !ready ||
      !target ||
      !lifetime ||
      lifetime.owner !== owner ||
      !lifetime.state ||
      lifetime.pending ||
      lifetime.reading
    ) {
      return false
    }
    lifetime.pending = true
    setPendingLifetime(lifetime)
    setError(null)
    try {
      const next = await mutateJiraSavedFilters(target, mutation)
      if (lifetimeRef.current !== lifetime) {
        return false
      }
      lifetime.state = next
      // Until the host saves the clear, only an explicit pick may bring its old selection back.
      const activeFilterId =
        lifetime.clearSelectionAfterRead && mutation.kind !== 'select' ? null : next.activeFilterId
      setSnapshot({ owner, state: { ...next, activeFilterId } })
      if (mutation.kind === 'select') {
        const active = next.filters.find(
          (filter) => filter.id === mutation.id && filter.id === next.activeFilterId
        )
        if (active) {
          setQuery(active.jql)
        } else if (mutation.id !== null || next.activeFilterId !== null) {
          return false
        }
        lifetime.clearSelectionAfterRead = false
      } else if (
        mutation.kind === 'save' &&
        !jiraHasWorkspace &&
        activeFilterId === mutation.filter.id
      ) {
        setQuery(mutation.filter.jql)
      } else if (mutation.kind === 'delete' && jiraActiveSavedFilterId === mutation.id) {
        setQuery('')
      }
      return true
    } catch (reason) {
      if (lifetimeRef.current === lifetime) {
        setError(
          readIpcErrorDetail(reason) ??
            t('jira.savedFilters.saveFailed', 'Could not save Jira filters.')
        )
      }
      throw reason
    } finally {
      lifetime.pending = false
      if (lifetimeRef.current === lifetime) {
        setPendingLifetime(null)
      }
    }
  }
  return {
    jiraSavedFilters: state.filters,
    jiraActiveSavedFilterId,
    jiraSavedFiltersReady: ready,
    jiraSavedFiltersLoading: loading,
    jiraSavedFiltersPending: pending,
    jiraSavedFiltersError: error,
    retryJiraSavedFilters: () => {
      if (lifetimeRef.current?.pending) {
        return
      }
      if (lifetimeRef.current) {
        lifetimeRef.current.reading = true
      }
      setRefresh((value) => value + 1)
    },
    applyJiraSavedFilter: (filter: JiraSavedFilter) => mutate({ kind: 'select', id: filter.id }),
    createJiraSavedFilter: async (filter: { name: string; jql: string }) => {
      await mutate({ kind: 'save', filter: { ...filter, id: createNonSecureContextUuid() } })
    },
    updateJiraSavedFilter: async (id: string, filter: { name: string; jql: string }) => {
      await mutate({ kind: 'save', filter: { ...filter, id } })
    },
    deleteJiraSavedFilter: async (id: string) => {
      await mutate({ kind: 'delete', id })
    },
    clearJiraSavedFilterSelection: async (): Promise<boolean> => {
      const lifetime = lifetimeRef.current
      if (!target || !lifetime || lifetime.owner !== owner || lifetime.pending) {
        return false
      }
      if (lifetime.reading || !ready || !lifetime.state) {
        lifetime.clearSelectionAfterRead = true
        return false
      }
      if (lifetime.state?.activeFilterId) {
        return mutate({ kind: 'select', id: null })
      }
      return true
    }
  }
}
