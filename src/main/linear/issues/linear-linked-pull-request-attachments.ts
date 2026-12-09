import type { LinearIssueLinkedPullRequest } from '../../../shared/linear/issue-types'

const PULL_REQUEST_URL_PATTERN =
  /^https:\/\/(?:github\.com\/[^/]+\/[^/]+\/pull|gitlab\.com\/.+\/-\/merge_requests)\/\d+(?:[/?#]|$)/

// Linear's GitHub/GitLab integrations record linked PRs as issue attachments.
export function mapLinearLinkedPullRequests(
  attachments: readonly { id: string; title: string; url: string; subtitle?: string | null }[]
): LinearIssueLinkedPullRequest[] {
  return attachments
    .filter((attachment) => PULL_REQUEST_URL_PATTERN.test(attachment.url))
    .map((attachment) => ({
      id: attachment.id,
      title: attachment.title,
      url: attachment.url,
      subtitle: attachment.subtitle ?? undefined
    }))
}
