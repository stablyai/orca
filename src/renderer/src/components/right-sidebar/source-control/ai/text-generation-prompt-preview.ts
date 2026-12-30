import type { SourceControlTextActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { buildBranchNamePrompt } from '../../../../../../shared/source-control/ai/naming/branch-name-from-work'
import { buildCommitMessagePrompt } from '../../../../../../shared/source-control/ai/generation/commit-message-generation'
import { buildPullRequestFieldsPrompt } from '../../../../../../shared/source-control/ai/generation/pull-request-generation'

// Keep placeholders live so copying the preview to edit rules preserves context (#20112).
export function buildBasePromptPreview(actionId: SourceControlTextActionId): string {
  switch (actionId) {
    case 'commitMessage':
      return buildCommitMessagePrompt(
        {
          branch: '{branch}',
          stagedSummary: '{stagedFiles}',
          stagedPatch: '{stagedPatch}'
        },
        ''
      )
    case 'pullRequest':
      return buildPullRequestFieldsPrompt(
        {
          branch: '{branch}',
          base: '{baseBranch}',
          branchChangedByPreparation: false,
          currentTitle: '{currentTitle}',
          currentBody: '{currentBody}',
          currentDraft: false,
          commitSummary: '{commitSummary}',
          changeSummary: '{changedFiles}',
          patch: '{patch}'
        },
        ''
      )
    case 'branchName':
      return buildBranchNamePrompt({
        firstPrompt: '{firstPrompt}',
        assistantMessage: '{assistantMessage}'
      })
  }
}
