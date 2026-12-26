import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  canUseIssueCommandForLinkedItemProvider,
  renderIssueCommandTemplate
} from '@/lib/workspace/creation/new-workspace'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '../../../../../shared/worktree/types'

const DEFAULT_REVIEW_PROMPT_TEMPLATE = 'Review {{artifact_url}}'

type ComposerIssueCommandInput = {
  enabled: boolean
  provider: FolderWorkspaceLinkedTask['provider'] | null
  issueNumber: number | null
  template: string
  artifactUrl: string | null
}

export function shouldPrepareComposerIssueCommand(input: ComposerIssueCommandInput): boolean {
  return (
    input.enabled &&
    canUseIssueCommandForLinkedItemProvider(input.provider) &&
    input.issueNumber !== null &&
    input.template.trim().length > 0
  )
}

export function buildTrustedComposerIssueCommand(
  input: ComposerIssueCommandInput & { trustDecision: 'run' | 'skip' }
): WorktreeCreationRequest['issueCommand'] | undefined {
  if (input.trustDecision !== 'run' || !shouldPrepareComposerIssueCommand(input)) {
    return undefined
  }
  return {
    command: renderIssueCommandTemplate(input.template.trim(), {
      issueNumber: input.issueNumber,
      artifactUrl: input.artifactUrl
    })
  }
}

/** The linked pull or merge request whose review prompt replaces the plain URL draft, if any. */
export function getReviewPromptTarget(
  linkedWorkItem: Pick<FolderWorkspaceLinkedTask, 'type' | 'number' | 'url'> | null,
  agent: string | null,
  note: string,
  /** The "PR #7 — title" note Orca fills in when a review is picked; the user did not write it. */
  autoNote: string
): { number: number; artifactUrl: string } | undefined {
  const isReview = linkedWorkItem?.type === 'pr' || linkedWorkItem?.type === 'mr'
  return isReview && linkedWorkItem.url && agent !== null && (!note.trim() || note === autoNote)
    ? { number: linkedWorkItem.number, artifactUrl: linkedWorkItem.url }
    : undefined
}

/** Null when the user declined the repo's text, so the caller keeps the plain linked URL. */
export function buildReviewDraftPrompt(input: {
  number: number
  artifactUrl: string
  template: string
  trustDecision: 'run' | 'skip'
}): string | null {
  const template = input.template.trim()
  if (template && input.trustDecision !== 'run') {
    return null
  }
  return renderIssueCommandTemplate(template || DEFAULT_REVIEW_PROMPT_TEMPLATE, {
    issueNumber: input.number,
    artifactUrl: input.artifactUrl
  })
}
