import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type {
  PrefetchGitHubTasksRepoResult,
  PrefetchGitHubTasksResult
} from '#shared/github/work-items/github-task-cache-types'

function formatRepoLabel(entry: PrefetchGitHubTasksRepoResult): string {
  if (entry.ownerRepo) {
    return githubRepoIdentityKey(entry.ownerRepo)
  }
  return entry.repoName ?? entry.repoPath ?? entry.repoId ?? '(unknown repo)'
}

export function formatGitHubPrefetchResult(result: PrefetchGitHubTasksResult): string {
  const lines = result.repos.map((entry) => {
    const label = formatRepoLabel(entry)
    if (entry.status === 'prefetched') {
      return `prefetched\t${label}\t${entry.issueCount} issue${entry.issueCount === 1 ? '' : 's'} (${entry.state})`
    }
    if (entry.status === 'skipped') {
      return `skipped\t${label}\tno GitHub repository`
    }
    return `failed\t${label}\t${entry.error ?? 'Unknown error'}`
  })
  lines.push(
    `Summary: ${result.prefetchedRepos} prefetched (${result.totalIssues} issue${result.totalIssues === 1 ? '' : 's'}), ${result.skippedRepos} skipped, ${result.failedRepos} failed.`
  )
  return lines.join('\n')
}
