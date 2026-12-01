import type { AiReviewSettings } from '../../shared/ai-review/ai-review-types'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { DiffComment } from '../../shared/file-review/diff-comment-types'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import type {
  CommitMessageAgentEnvironmentResolvers,
  CommitMessageAgentRuntimeTarget
} from '../text-generation/execution/commit-message-agent-environment'

/** The worktree a review runs in, resolved on the host that owns it. */
export type AiReviewTarget = {
  worktreeId: string
  /** Selector the note write goes back through. */
  selector: string
  cwd: string
  gitOptions: GitRuntimeOptions
  agentEnvironment?: CommitMessageAgentEnvironmentResolvers
  agentRuntimeTarget: CommitMessageAgentRuntimeTarget
  agentCmdOverrides?: Partial<Record<TuiAgent, string>> | null
  /** This host's own saved preferences, used when the caller (e.g. the CLI) sends none. */
  hostSettings?: AiReviewSettings
}

export type AiReviewHost = {
  resolveTarget(selector: string): Promise<AiReviewTarget>
  readNotes(worktreeId: string): DiffComment[] | undefined
  /** Writes the reviewer's result; `base` is the list it was computed from, so concurrent edits merge. */
  writeNotes(selector: string, next: DiffComment[], base: DiffComment[]): Promise<unknown>
  notify(title: string, body: string): void
}
