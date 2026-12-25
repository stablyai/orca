import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitNotices } from './commit-notices'

// A failed generation reports its raw error, which can quote an unbroken runtime socket path.
const LONG_GENERATE_ERROR =
  'Error invoking remote method "git:generateCommitMessage": /home/dev/.orca/runtime/69f0c1a2b3d4e5f60718293a4b5c6d7e8f90a1b2/orcad-state.server.sock: connect ECONNREFUSED'

export const longGenerateError = defineFixture({
  width: 320,
  render: () => (
    <CommitNotices
      worktreeId="wt-1"
      groupId={null}
      commitError={null}
      commitFailureRecoveryPrompt={null}
      pushRecovery={null}
      remoteActionError={null}
      generateError={LONG_GENERATE_ERROR}
      sourceControlAiActionsVisible={false}
      isFixingCommitFailureWithAI={false}
      isFixingPushFailureWithAI={false}
      onFixCommitFailureWithAI={() => false}
      onFixPushFailureWithAI={() => false}
      commitFailureSummary={null}
      commitFailureKindLabel={null}
      hasCommitFailureDetails={false}
    />
  ),
  interact: (frame) => {
    const line = frame.querySelector<HTMLElement>('p[role="alert"]')
    if (!line) {
      throw new Error('expected the commit generation error')
    }
    const textRange = document.createRange()
    textRange.selectNodeContents(line)
    if (textRange.getBoundingClientRect().width > line.clientWidth + 1) {
      throw new Error('The commit generation error must wrap inside the sidebar')
    }
  }
})
