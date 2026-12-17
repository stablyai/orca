import type { LinkedWorkItemContext } from '@/lib/work-items/linked-work-item-context'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '../../../../../shared/worktree/types'
import { slugifyForWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'

export const CLIENT_PLATFORM: NodeJS.Platform = navigator.userAgent.includes('Windows')
  ? 'win32'
  : navigator.userAgent.includes('Mac')
    ? 'darwin'
    : 'linux'

export type LinkedWorkItemSummary = Omit<FolderWorkspaceLinkedTask, 'provider'> & {
  provider?: FolderWorkspaceLinkedTask['provider']
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  linearBranchName?: string
  linkedContext?: LinkedWorkItemContext
}

export function canUseIssueCommandForLinkedItemProvider(
  provider: FolderWorkspaceLinkedTask['provider'] | null
): boolean {
  return provider === 'github' || provider === 'gitlab'
}

// Linked work items without user prompt or issueCommand still need an actionable default task.
export const DEFAULT_ISSUE_COMMAND_TEMPLATE = 'Complete {{artifact_url}}'

/** Prefer artifact_url while retaining issue substitutions for unmigrated orca.yaml/.orca/issue-command templates. */
export function renderIssueCommandTemplate(
  template: string,
  vars: { issueNumber: number | null; artifactUrl: string | null }
): string {
  const { issueNumber, artifactUrl } = vars
  let rendered = template
  if (artifactUrl !== null) {
    rendered = rendered.replace(/\{\{artifact_url\}\}/g, artifactUrl)
  }
  if (issueNumber !== null) {
    rendered = rendered.replace(/\{\{issue\}\}/g, String(issueNumber))
  }
  return rendered
}

export function getAttachmentLabel(pathValue: string): string {
  const segments = pathValue.split(/[/\\]/)
  return segments.at(-1) || pathValue
}

export function getWorkspaceSeedName(args: {
  explicitName: string
  prompt: string
  linkedIssueNumber: number | null
  linkedPR: number | null
  /** Use repo-unique marine names when other sources yield none; literal workspace seeds collide. */
  fallbackName?: string
}): string {
  const { explicitName, prompt, linkedIssueNumber, linkedPR, fallbackName } = args
  if (explicitName.trim()) {
    return explicitName.trim()
  }
  if (linkedPR !== null) {
    return `pr-${linkedPR}`
  }
  if (linkedIssueNumber !== null) {
    return `issue-${linkedIssueNumber}`
  }
  // Bound free-form prompts to usable branch seeds; emoji/CJK/punctuation may sanitize away entirely, requiring stable fallback.
  if (prompt.trim()) {
    const slug = slugifyForWorkspaceName(prompt)
    if (slug) {
      return slug
    }
  }
  if (fallbackName && fallbackName.trim()) {
    return fallbackName.trim()
  }
  // Optional empty prompts still need a stable workspace/branch seed.
  return 'workspace'
}
