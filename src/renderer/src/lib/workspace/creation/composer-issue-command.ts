import type { WorktreeCreationHookPreparation } from './worktree-creation-hook-preparation-request'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  canUseIssueCommandForLinkedItemProvider,
  renderIssueCommandTemplate
} from '@/lib/workspace/creation/new-workspace'
import {
  DEFAULT_REPO_COMMAND_TEMPLATE,
  getRepoCommandKindForLinkedItemType,
  type RepoCommandKind
} from '../../../../../shared/workspace-setup/repo-command-kind'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '../../../../../shared/worktree/types'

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

/** Null when the user declined the repo's text, so the caller keeps the plain linked URL. */
export function buildLinkedItemDraftPrompt(input: {
  kind: RepoCommandKind
  number: number
  artifactUrl: string
  template: string
  trustDecision: 'run' | 'skip'
}): string | null {
  const template = input.template.trim()
  if (template && input.trustDecision !== 'run') {
    return null
  }
  return renderIssueCommandTemplate(template || DEFAULT_REPO_COMMAND_TEMPLATE[input.kind], {
    issueNumber: input.number,
    artifactUrl: input.artifactUrl
  })
}

/** Setup trust applies to folder projects too; the issue and review templates need a Git repo. */
export function planRepoCommandPreparation(input: {
  executionHostId: ExecutionHostId | null | undefined
  enabled: boolean
  /** Only for issues: a review template never runs as a command, so every opener may use it. */
  issueAutomation: boolean
  provider: FolderWorkspaceLinkedTask['provider'] | null
  linkedWorkItem: Pick<FolderWorkspaceLinkedTask, 'type' | 'number' | 'url'> | null
  issueNumber: number | null
  becomesDraft: boolean
}): WorktreeCreationHookPreparation {
  const { provider, linkedWorkItem, issueNumber } = input
  const kind = linkedWorkItem ? getRepoCommandKindForLinkedItemType(linkedWorkItem.type) : 'issue'
  const executionHostId = input.executionHostId ?? undefined
  if (
    !input.enabled ||
    !executionHostId ||
    !canUseIssueCommandForLinkedItemProvider(provider) ||
    (kind === 'issue' && !input.issueAutomation)
  ) {
    return { executionHostId }
  }
  // As the agent's prompt, the template is not also run as a shell command.
  if (input.becomesDraft && linkedWorkItem?.url) {
    const { number, url } = linkedWorkItem
    return {
      executionHostId,
      draftTemplate: { kind, number, artifactUrl: url }
    }
  }
  return issueNumber === null || !input.issueAutomation
    ? { executionHostId }
    : {
        executionHostId,
        issueCommand: { provider, issueNumber, artifactUrl: linkedWorkItem?.url ?? null }
      }
}
