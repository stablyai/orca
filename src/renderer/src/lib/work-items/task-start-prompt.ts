import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import type { LinearIssue } from '../../../../shared/linear/issue-types'

export type TaskStartSource =
  | ({ provider: 'github' } & Pick<GitHubWorkItem, 'type' | 'number' | 'title' | 'url'>)
  | ({ provider: 'gitlab' } & Pick<GitLabWorkItem, 'type' | 'number' | 'title' | 'url'>)
  | ({ provider: 'linear' } & Pick<LinearIssue, 'identifier' | 'title' | 'url'>)
  | ({ provider: 'jira' } & Pick<JiraIssue, 'key' | 'title' | 'url'>)

function describeTaskStartSource(source: TaskStartSource): string {
  switch (source.provider) {
    case 'github':
      return `GitHub ${source.type === 'pr' ? 'pull request' : 'issue'} #${source.number}`
    case 'gitlab':
      return source.type === 'mr'
        ? `GitLab merge request !${source.number}`
        : `GitLab issue #${source.number}`
    case 'linear':
      return `Linear issue ${source.identifier}`
    case 'jira':
      return `Jira issue ${source.key}`
  }
}

/** Identity and link only; the issue body stays out of the first message because it is untrusted prose. */
export function buildTaskStartPrompt(source: TaskStartSource): string {
  return `Complete ${describeTaskStartSource(source)}: ${source.title}\n\n${source.url}`
}
