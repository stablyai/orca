import { useEffect, useState } from 'react'
import type { PickerOption } from '@/components/github/PRFilterPickers'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { appStoreActions } from '@/store/actions'
import { errorMessage } from '#shared/errors/error-message'
import type { LinearProjectSummary } from '#shared/linear/project-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

const PROJECT_OPTION_LIMIT = 50

type ProjectSearch = {
  sourceContext: TaskSourceContext | null
  workspaceId: string
  query: string
  projects: LinearProjectSummary[]
  error: string | null
}

export type LinearProjectFilterOptions = {
  options: PickerOption[]
  namesById: Map<string, string>
  loading: boolean
  error: string | null
  onQueryChange: (query: string) => void
}

export function useLinearProjectFilterOptions({
  open,
  selectedIds = [],
  sourceContext,
  workspaceId
}: {
  open: boolean
  selectedIds?: readonly string[]
  sourceContext: TaskSourceContext | null
  workspaceId: string | null
}): LinearProjectFilterOptions {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<ProjectSearch | null>(null)
  const [namesById, setNamesById] = useState(() => new Map<string, string>())
  const trimmedQuery = open ? query.trim() : ''

  // One read returns at most 50 projects, so Linear does the searching.
  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    if (!workspaceId) {
      return
    }
    let cancelled = false
    const timeout = window.setTimeout(
      () => {
        void appStoreActions
          .listLinearProjects(trimmedQuery, PROJECT_OPTION_LIMIT, workspaceId, { sourceContext })
          .then(
            ({ items, errors }) => ({ projects: items, error: errors?.[0]?.message ?? null }),
            (error: unknown) => ({ projects: [], error: errorMessage(error) })
          )
          .then(({ projects, error }) => {
            if (cancelled) {
              return
            }
            setSearch({
              sourceContext,
              workspaceId,
              query: trimmedQuery,
              projects,
              error: error === null ? null : taskProviderErrorText(error)
            })
            setNamesById(
              (names) => new Map([...names, ...projects.map(({ id, name }) => [id, name] as const)])
            )
          })
      },
      trimmedQuery ? 150 : 0
    )
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [open, sourceContext, trimmedQuery, workspaceId])

  // A restored filter has ids only.
  const unnamedIds = selectedIds.filter((id) => !namesById.has(id)).join('\0')
  useEffect(() => {
    if (!workspaceId || !unnamedIds) {
      return
    }
    let cancelled = false
    void Promise.allSettled(
      unnamedIds
        .split('\0')
        .map((id) => appStoreActions.fetchLinearProject(id, workspaceId, { sourceContext }))
    ).then((results) => {
      const found = results.flatMap((result) =>
        result.status === 'fulfilled' && result.value
          ? [[result.value.id, result.value.name] as const]
          : []
      )
      if (!cancelled && found.length > 0) {
        setNamesById((names) => new Map([...names, ...found]))
      }
    })
    return () => {
      cancelled = true
    }
  }, [sourceContext, unnamedIds, workspaceId])

  const current =
    search?.workspaceId === workspaceId && search.sourceContext === sourceContext ? search : null
  const projects = current?.projects ?? []
  const foundIds = new Set(projects.map((project) => project.id))
  const loading = current?.query !== trimmedQuery
  // Once Linear has answered a search, only its matches belong in the list.
  const keptIds = loading || !trimmedQuery ? selectedIds.filter((id) => !foundIds.has(id)) : []
  return {
    options: [
      ...keptIds.map((id) => ({ key: id, primary: namesById.get(id) ?? id })),
      ...projects.map((project) => ({ key: project.id, primary: project.name }))
    ],
    namesById,
    loading,
    error: current?.error ?? null,
    onQueryChange: setQuery
  }
}
