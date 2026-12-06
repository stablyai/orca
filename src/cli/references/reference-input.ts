import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { JiraIssue } from '../../shared/jira/jira-types'
import {
  isResolvedJiraIssueMatch,
  JIRA_ISSUE_KEY_PATTERN,
  parseJiraIssueUrl
} from '../../shared/jira/jira-issue-url'
import { WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY } from '../../shared/workspace-attachments/workspace-attachment-capabilities'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../../shared/workspace-attachments/workspace-reference-identity'
import { isUnattributedSelfHostedUrl } from '../../shared/workspace-attachments/workspace-reference-attribution'

import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalStringFlag, getRepeatedStringFlag } from '../arguments/flags'
import { resolveJiraTarget } from '../jira/jira-target'

// `selfHostedUrl`: a self-hosted issue or PR URL the host must attribute (only Gitea servers it knows).
type ReferenceInput = { key: string } | { item: WorkspaceAttachment } | { selfHostedUrl: string }

function invalidReference(error: unknown): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    error instanceof Error ? error.message : 'Pass a full issue or review URL.'
  )
}

function dedupeReferences(references: WorkspaceAttachment[]): WorkspaceAttachment[] {
  return [
    ...new Map(references.map((item) => [getWorkspaceReferenceIdentity(item), item])).values()
  ]
}

export function parseReferenceUrls(urls: string[]): WorkspaceAttachment[] {
  try {
    return dedupeReferences(urls.map((url) => parseWorkspaceReferenceUrl(url)))
  } catch (error) {
    throw invalidReference(error)
  }
}

function parseReferenceUrlInput(
  value: string
): { item: WorkspaceAttachment } | { selfHostedUrl: string } {
  try {
    return { item: parseWorkspaceReferenceUrl(value) }
  } catch (error) {
    if (isUnattributedSelfHostedUrl(value)) {
      return { selfHostedUrl: value }
    }
    throw invalidReference(error)
  }
}

export function parseReferenceInputs(values: string[]): ReferenceInput[] {
  return values.map((value) =>
    JIRA_ISSUE_KEY_PATTERN.test(value.trim())
      ? { key: value.trim().toUpperCase() }
      : parseReferenceUrlInput(value)
  )
}

async function resolveSelfHostedUrl(
  context: HandlerContext,
  url: string
): Promise<WorkspaceAttachment> {
  // Older hosts lack the method; they keep the plain unsupported-URL error.
  const gitea = await context.client
    .call<{ gitea: boolean }>('gitea.matchReferenceUrl', { url })
    .then(({ result }) => result.gitea)
    .catch(() => false)
  if (!gitea) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Unsupported reference URL. For a Gitea issue or pull request, connect its server in Settings → Integrations (or set ORCA_GITEA_API_BASE_URL) on the Orca host.'
    )
  }
  try {
    return parseWorkspaceReferenceUrl(url, 'gitea')
  } catch (error) {
    throw invalidReference(error)
  }
}

/** URLs to remove: matched against saved links, so a disconnected Gitea server's links stay removable. */
export function parseRemovalReferenceUrls(urls: string[]): WorkspaceAttachment[] {
  try {
    return dedupeReferences(
      urls.map((url) => {
        const input = parseReferenceUrlInput(url)
        return 'item' in input ? input.item : parseWorkspaceReferenceUrl(url, 'gitea')
      })
    )
  } catch (error) {
    throw invalidReference(error)
  }
}

export async function resolveReferenceInputs(
  context: HandlerContext,
  inputs: ReferenceInput[]
): Promise<WorkspaceAttachment[]> {
  getOptionalStringFlag(context.flags, 'reference-site')
  const firstKey = inputs.find((input) => 'key' in input)
  const target =
    firstKey && 'key' in firstKey
      ? await resolveJiraTarget(context, firstKey.key, { siteFlag: 'reference-site' })
      : undefined
  const resolvedKeys = new Map<string, WorkspaceAttachment>()
  const references = new Map<string, WorkspaceAttachment>()
  for (const input of inputs) {
    let item: WorkspaceAttachment
    if ('item' in input) {
      item = input.item
    } else if ('selfHostedUrl' in input) {
      item = await resolveSelfHostedUrl(context, input.selfHostedUrl)
    } else {
      const cached = resolvedKeys.get(input.key)
      if (cached) {
        item = cached
      } else {
        if (!target) {
          throw new RuntimeClientError('invalid_argument', 'No Jira site selected for issue keys.')
        }
        const { result: issue } = await context.client.call<JiraIssue | null>(
          'jira.lookupIssueSummary',
          { key: input.key, siteId: target.siteId }
        )
        const parsed = parseJiraIssueUrl(issue?.url ?? '')
        if (
          !issue ||
          !parsed ||
          !isResolvedJiraIssueMatch(parsed, target.site, issue) ||
          parsed.issueKey !== input.key ||
          !issue.title.trim()
        ) {
          throw new RuntimeClientError(
            'jira_issue_unavailable',
            `Jira did not return issue ${input.key} with a title on the selected site.`
          )
        }
        item = { ...parseReferenceUrls([issue.url])[0], title: issue.title }
        resolvedKeys.set(input.key, item)
      }
    }
    const identity = getWorkspaceReferenceIdentity(item)
    references.set(identity, { ...references.get(identity), ...item })
  }
  return [...references.values()]
}

export async function assertReferenceWritesSupported(client: RuntimeClient): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot merge reference changes safely. Update Orca on the execution host.'
    )
  }
}

export function getCreateReferenceInputs(
  flags: Map<string, string | boolean>
): ReferenceInput[] | undefined {
  if (!flags.has('reference')) {
    if (flags.has('reference-site')) {
      throw new RuntimeClientError('invalid_argument', '--reference-site requires --reference.')
    }
    return undefined
  }
  const legacy = ['issue', 'pr', 'linear-issue', 'gitlab-issue', 'gitlab-mr'].find((name) =>
    flags.has(name)
  )
  if (legacy) {
    throw new RuntimeClientError('invalid_argument', `Cannot combine --reference with --${legacy}.`)
  }
  const urls = getRepeatedStringFlag(flags, 'reference')
  if (urls.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--reference requires a full issue or review URL, or a Jira issue key.'
    )
  }
  getOptionalStringFlag(flags, 'reference-site')
  return parseReferenceInputs(urls)
}
