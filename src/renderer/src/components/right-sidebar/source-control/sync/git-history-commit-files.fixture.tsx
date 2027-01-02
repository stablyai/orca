import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { GitHistoryCommitFiles, type GitHistoryCommitFilesState } from './git-history-commit-files'

const LONG_GIT_ERROR =
  'Error: could not load commit files: /home/dev/workspaces/acme_platform/.git/objects/pack/pack-0e97274d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a.pack'

const state: GitHistoryCommitFilesState = { status: 'error', error: LONG_GIT_ERROR }

// A failed commit file read quotes an absolute git path; it must wrap in the 320px Git Graph pane.
export const longGitErrorScenario = defineFixture({
  width: 320,
  render: () => <GitHistoryCommitFiles state={state} scrollElement={null} onOpenFile={() => {}} />
})
