import type { HostIdentityFence } from '@/runtime/rpc/environment-revisions/host-identity-fence'
import type { GhAccountBinding } from '#shared/github/accounts/account-binding'
import { createContext, useContext } from 'react'
import type { GitHubWorkItemTarget } from '../../../../../shared/github/work-items/work-item-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

export const GitHubWorkItemTargetContext = createContext<{
  resource: GitHubWorkItemTarget
  issueComments?: {
    supported: boolean
    refreshTask?: () => Promise<void>
    cacheKey: string
    repo: string
    expectedGhAccount: GhAccountBinding | null
    fence: HostIdentityFence
  }
  target: RuntimeClientTarget
  sourceContext?: TaskSourceContext | null
} | null>(null)

export function useGitHubWorkItemTarget() {
  return useContext(GitHubWorkItemTargetContext)
}
