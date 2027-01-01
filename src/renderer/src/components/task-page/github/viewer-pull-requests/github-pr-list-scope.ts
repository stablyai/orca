// Per-device view choice like the roadmap zoom; synced settings would need a cross-version field.
export type GitHubPRListScope = 'projects' | 'github'

const STORAGE_KEY = 'orca.tasks.githubPullRequestScope'

export function loadGitHubPRListScope(): GitHubPRListScope {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'github' ? 'github' : 'projects'
  } catch {
    return 'projects'
  }
}

export function saveGitHubPRListScope(scope: GitHubPRListScope): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, scope)
  } catch {
    // localStorage may be disabled; the scope then lasts for this session only.
  }
}
