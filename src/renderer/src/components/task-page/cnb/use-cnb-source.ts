import { useMemo, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { localCnbProject } from '../../../../../shared/work-items/cnb-tasks'
import type { Repo } from '../../../../../shared/repository/repo-types'

export function useCnbSource(repos: readonly Repo[], pageData: object) {
  const projects = useMemo(
    () =>
      isWebClientLocation()
        ? []
        : repos.flatMap((repo) => {
            const path = localCnbProject(repo)
            return path ? [{ id: repo.id, path }] : []
          }),
    [repos]
  )
  const [openedFor, setOpenedFor] = useState<object | null>(null)
  return {
    projects,
    active: projects.length > 0 && openedFor === pageData,
    select: (active: boolean) => setOpenedFor(active ? pageData : null)
  }
}
