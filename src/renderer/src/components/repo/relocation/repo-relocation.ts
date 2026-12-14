import { create } from 'zustand'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'

export function canRelocateRepo(repo: Repo): boolean {
  return isGitRepoKind(repo) && isRepoOnCatalogHost(repo) && !isWebClientLocation()
}

type Selection = { repo: Repo; path: string }
export const useRepoRelocation = create<Selection | null>(() => null)

export async function chooseRepoLocation(repo: Repo): Promise<void> {
  if (!canRelocateRepo(repo) || useRepoRelocation.getState()) {
    return
  }
  try {
    const path = await window.api.repos.pickDirectory()
    if (path && !useRepoRelocation.getState()) {
      useRepoRelocation.setState({ repo, path }, true)
    }
  } catch (error) {
    toast.error(translate('repoLocation.pickError', 'Could not open the folder picker'), {
      description: String(error)
    })
  }
}
