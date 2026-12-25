import type { SourceControlTextActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { buildBranchNamePrompt } from '../../../../../../shared/source-control/ai/naming/branch-name-from-work'
import { buildCommitMessagePrompt } from '../../../../../../shared/source-control/ai/generation/commit-message-generation'
import { buildPullRequestFieldsPrompt } from '../../../../../../shared/source-control/ai/generation/pull-request-generation'

export function buildBasePromptPreview(actionId: SourceControlTextActionId): string {
  switch (actionId) {
    case 'commitMessage':
      return buildCommitMessagePrompt(
        {
          branch: 'feature/example',
          stagedSummary: 'M src/example.ts',
          stagedPatch: 'diff --git a/src/example.ts b/src/example.ts\n+addSourceControlAiPreview()'
        },
        ''
      )
    case 'pullRequest':
      return buildPullRequestFieldsPrompt(
        {
          branch: 'feature/example',
          base: 'main',
          branchChangedByPreparation: false,
          currentTitle: 'Draft title',
          currentBody: 'Draft description',
          currentDraft: false,
          commitSummary: 'a1b2c3d Add Source Control AI prompt previews',
          changeSummary: 'src/example.ts | 12 ++++++++++--',
          patch: 'diff --git a/src/example.ts b/src/example.ts\n+addSourceControlAiPreview()'
        },
        ''
      )
    case 'branchName':
      return buildBranchNamePrompt({
        firstPrompt: 'Add source-control AI prompt previews',
        assistantMessage: 'I will update the generation dialog variable chip preview.'
      })
  }
}
