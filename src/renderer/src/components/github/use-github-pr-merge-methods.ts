import { useMemo } from 'react'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import type { GitHubPRMergeMethodSettings } from '#shared/github/pull-requests/pull-request-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useGitHubPRMergeMethods(settings?: GitHubPRMergeMethodSettings | null) {
  const preferred = useAppStoreKey('settings', (s) => s?.githubMergeMethod)
  return useMemo(() => {
    // Only override a known choice: the resolver also handles missing repository metadata.
    if (preferred && preferred !== 'github' && settings?.allowedMethods[preferred] === true) {
      return resolveGitHubPRMergeMethods({ ...settings, defaultMethod: preferred })
    }
    return resolveGitHubPRMergeMethods(settings)
  }, [settings, preferred])
}
