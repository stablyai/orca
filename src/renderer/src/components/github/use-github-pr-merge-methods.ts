import { useMemo } from 'react'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useGitHubPRMergeMethods(
  pr: Pick<GitHubWorkItem, 'mergeMethodSettings' | 'baseRefName' | 'stack'> | null | undefined
) {
  const settings = pr?.mergeMethodSettings
  const target = pr?.stack?.baseRefName ?? pr?.baseRefName
  const preferred = useAppStoreKey('settings', (s) => s?.githubMergeMethod)
  return useMemo(() => {
    // Tasks rows can have repository defaults without any rules for the target branch.
    if (
      target &&
      settings?.checkedBaseRef === target &&
      preferred &&
      preferred !== 'github' &&
      settings.allowedMethods[preferred] === true
    ) {
      return resolveGitHubPRMergeMethods({ ...settings, defaultMethod: preferred })
    }
    return resolveGitHubPRMergeMethods(settings)
  }, [settings, target, preferred])
}
