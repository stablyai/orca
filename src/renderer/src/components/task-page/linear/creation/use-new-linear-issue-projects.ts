import { useEffect, useState } from 'react'
import type { LinearProjectSummary } from '#shared/linear/project-types'
import type { RowLessSource } from '@/runtime/hosts/selection/default-creation-host'
import { linearListProjects } from '@/runtime/linear/runtime-linear-project-client'

const NO_PROJECTS: LinearProjectSummary[] = []

export function useNewLinearIssueProjects({
  open,
  targetTeam,
  selectedLinearWorkspaceId,
  source,
  sourceKey
}: {
  open: boolean
  targetTeam: { id: string; workspaceId?: string | null } | null
  selectedLinearWorkspaceId: string
  source: RowLessSource
  sourceKey: string
}) {
  const workspaceId =
    targetTeam?.workspaceId ||
    (selectedLinearWorkspaceId !== 'all' ? selectedLinearWorkspaceId : null)
  const key = open && targetTeam ? JSON.stringify([sourceKey, workspaceId, targetTeam.id]) : null
  const [result, setResult] = useState<{
    key: string
    items: LinearProjectSummary[]
    failed: boolean
  } | null>(null)
  useEffect(() => {
    if (key === null) {
      setResult(null)
      return
    }
    let cancelled = false
    const publish = (items: LinearProjectSummary[], failed: boolean) => {
      if (!cancelled) {
        // A failed re-read of the same list keeps the projects already shown.
        setResult((previous) => ({
          key,
          items: failed && items.length === 0 && previous?.key === key ? previous.items : items,
          failed
        }))
      }
    }
    void linearListProjects(source, undefined, 100, workspaceId)
      .then((page) => publish(page.items, Boolean(page.errors?.length)))
      .catch(() => publish(NO_PROJECTS, true))
    return () => {
      cancelled = true
    }
  }, [key, source, workspaceId])
  const current = result?.key === key ? result : null
  return {
    newLinearIssueProjects: current?.items ?? NO_PROJECTS,
    newLinearIssueProjectsLoading: key !== null && current === null,
    newLinearIssueProjectsFailed: current?.failed ?? false
  }
}
