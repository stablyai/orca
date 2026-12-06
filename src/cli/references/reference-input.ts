import type { GitLabAuthDiagnostic } from '../../shared/gitlab/gitlab-types'
import type { ReferenceWorkspace } from '../../shared/workspace-attachments/runtime-reference-contracts'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { JiraIssue } from '../../shared/jira/jira-types'
import {
  isResolvedJiraIssueMatch,
  JIRA_ISSUE_KEY_PATTERN,
  parseJiraIssueUrl
} from '../../shared/jira/jira-issue-url'
import { WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY } from '../../shared/workspace-attachments/workspace-attachment-capabilities'
import { getWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachments'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../../shared/workspace-attachments/workspace-reference-identity'

import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalStringFlag, getRepeatedStringFlag } from '../arguments/flags'
import { resolveJiraTarget } from '../jira/jira-target'

type AmbiguousGitLabIssueInput = {
  ambiguousGitLabIssueUrl: string
  message: string
}

type ReferenceInput = { key: string } | { item: WorkspaceAttachment } | AmbiguousGitLabIssueInput

function parseReferenceUrlOrAmbiguousGitLabIssue(
  value: string
): WorkspaceAttachment | AmbiguousGitLabIssueInput {
  try {
    return parseWorkspaceReferenceUrl(value)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Pass a full issue or review URL.'
    try {
      const candidate = parseWorkspaceReferenceUrl(value, 'gitlab')
      if (candidate.type === 'issue') {
        return { ambiguousGitLabIssueUrl: value.trim(), message }
      }
    } catch {
      // Keep the original error when even a GitLab hint cannot parse the URL.
    }
    throw new RuntimeClientError('invalid_argument', message)
  }
}

export function parseReferenceUrls(urls: string[]): WorkspaceAttachment[] {
  try {
    const references = urls.map((url) => parseWorkspaceReferenceUrl(url))
    return [
      ...new Map(references.map((item) => [getWorkspaceReferenceIdentity(item), item])).values()
    ]
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : 'Pass a full issue or review URL.'
    )
  }
}

export function parseRemovableReferenceUrls(
  urls: string[]
): (WorkspaceAttachment | AmbiguousGitLabIssueInput)[] {
  return urls.map((url) => parseReferenceUrlOrAmbiguousGitLabIssue(url))
}

export function parseReferenceInputs(values: string[]): ReferenceInput[] {
  return values.map((value) => {
    if (JIRA_ISSUE_KEY_PATTERN.test(value.trim())) {
      return { key: value.trim().toUpperCase() }
    }
    const parsed = parseReferenceUrlOrAmbiguousGitLabIssue(value)
    return 'ambiguousGitLabIssueUrl' in parsed ? parsed : { item: parsed }
  })
}

function hostFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null
  }
  try {
    return new URL(rawUrl).host.toLowerCase()
  } catch {
    return null
  }
}

function urlHostMatchesGitLabHost(url: URL, knownHost: string): boolean {
  const normalizedKnown = knownHost.trim().toLowerCase()
  if (!normalizedKnown) {
    return false
  }
  const urlHost = url.host.toLowerCase()
  if (urlHost === normalizedKnown) {
    return true
  }
  return !normalizedKnown.includes(':') && url.hostname.toLowerCase() === normalizedKnown
}

function workspaceHasGitLabHostEvidence(
  workspace: ReferenceWorkspace | undefined,
  url: URL
): boolean {
  if (!workspace) {
    return false
  }
  const context = workspace.linkedTaskSourceContext
  if (context?.provider === 'gitlab' && context.providerIdentity?.provider === 'gitlab') {
    const host = hostFromUrl(context.providerIdentity.webUrl)
    if (host && urlHostMatchesGitLabHost(url, host)) {
      return true
    }
  }
  for (const item of getWorkspaceAttachments(workspace)) {
    if (item.provider !== 'gitlab') {
      continue
    }
    const itemHost = hostFromUrl(item.url)
    if (itemHost && urlHostMatchesGitLabHost(url, itemHost)) {
      return true
    }
    const identity = item.taskSourceContext?.providerIdentity
    if (identity?.provider === 'gitlab') {
      const identityHost = hostFromUrl(identity.webUrl)
      if (identityHost && urlHostMatchesGitLabHost(url, identityHost)) {
        return true
      }
    }
  }
  return false
}

export function readDiagnosedGitLabHosts(client: RuntimeClient): Promise<readonly string[]> {
  return client
    .call<GitLabAuthDiagnostic>('gitlab.diagnoseAuth', {})
    .then((response) => (Array.isArray(response.result?.hosts) ? response.result.hosts : []))
    .catch(() => [])
}

export async function resolveAmbiguousGitLabIssueUrl(
  client: RuntimeClient,
  entry: AmbiguousGitLabIssueInput,
  options?: {
    workspace?: ReferenceWorkspace
    readDiagnosedHosts?: () => Promise<readonly string[]>
  }
): Promise<WorkspaceAttachment> {
  const url = new URL(entry.ambiguousGitLabIssueUrl)
  if (workspaceHasGitLabHostEvidence(options?.workspace, url)) {
    return parseWorkspaceReferenceUrl(entry.ambiguousGitLabIssueUrl, 'gitlab')
  }
  const hosts = await (options?.readDiagnosedHosts
    ? options.readDiagnosedHosts()
    : readDiagnosedGitLabHosts(client))
  if (hosts.some((host) => urlHostMatchesGitLabHost(url, host))) {
    return parseWorkspaceReferenceUrl(entry.ambiguousGitLabIssueUrl, 'gitlab')
  }
  throw new RuntimeClientError('invalid_argument', entry.message)
}

export async function resolveReferenceInputs(
  context: HandlerContext,
  inputs: ReferenceInput[],
  options?: { workspace?: ReferenceWorkspace }
): Promise<WorkspaceAttachment[]> {
  getOptionalStringFlag(context.flags, 'reference-site')
  const firstKey = inputs.find((input) => 'key' in input)
  const target =
    firstKey && 'key' in firstKey
      ? await resolveJiraTarget(context, firstKey.key, { siteFlag: 'reference-site' })
      : undefined
  const resolvedKeys = new Map<string, WorkspaceAttachment>()
  const references = new Map<string, WorkspaceAttachment>()
  let diagnosedHostsPromise: Promise<readonly string[]> | null = null
  const readDiagnosedHosts = () => {
    diagnosedHostsPromise ??= readDiagnosedGitLabHosts(context.client)
    return diagnosedHostsPromise
  }
  for (const input of inputs) {
    let item: WorkspaceAttachment
    if ('item' in input) {
      item = input.item
    } else if ('ambiguousGitLabIssueUrl' in input) {
      item = await resolveAmbiguousGitLabIssueUrl(context.client, input, {
        workspace: options?.workspace,
        readDiagnosedHosts
      })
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
