import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitArea } from './commit-area'
import { CommitNotices } from './commit-notices'
import { resolveCommitAreaPrimaryAction } from '@/lib/source-control/actions/source-control-primary-action'
import type { PrimaryActionInputs } from '@/lib/source-control/actions/source-control-primary-action-types'
import { resolveDropdownItems } from '../panel/source-control-dropdown-items'

// A failed generation reports its raw error, which can quote an unbroken runtime socket path.
const LONG_GENERATE_ERROR =
  'Error invoking remote method "git:generateCommitMessage": /home/dev/.orca/runtime/69f0c1a2b3d4e5f60718293a4b5c6d7e8f90a1b2/orcad-state.server.sock: connect ECONNREFUSED'

const PRE_COMMIT_HOOK_ERROR = `husky - pre-commit script failed (code 1)
> pnpm lint-staged
src/renderer/src/components/App.tsx:42:5 error: Unexpected console statement (no-console)
Found 1 error.`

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

export const commitBlockedHook = defineFixture({
  width: 310,
  render: () => {
    const inputs = {
      stagedCount: 2,
      hasUnstagedChanges: false,
      hasStageableChanges: false,
      hasPartiallyStagedChanges: false,
      hasMessage: true,
      hasUnresolvedConflicts: false,
      isCommitting: false,
      isRemoteOperationActive: false,
      upstreamStatus: { hasUpstream: true, upstreamName: 'origin/main', ahead: 0, behind: 0 }
    } satisfies PrimaryActionInputs
    return (
      <div className="bg-sidebar py-2">
        <CommitArea
          worktreeId="wt-1"
          groupId="group-1"
          commitMessage="fix: tighten recovery notice layout"
          commitError={PRE_COMMIT_HOOK_ERROR}
          commitFailureRecoveryPrompt="Fix pre-commit hook failure"
          pushRecovery={null}
          remoteActionError={null}
          isCommitting={false}
          isFixingCommitFailureWithAI={false}
          isFixingPushFailureWithAI={false}
          sourceControlAiActionsVisible
          aiAgentConfigured
          isGenerating={false}
          generateError={null}
          stagedCount={2}
          hasPartiallyStagedChanges={false}
          hasUnresolvedConflicts={false}
          isRemoteOperationActive={false}
          inFlightRemoteOpKind={null}
          primaryAction={resolveCommitAreaPrimaryAction(inputs)}
          dropdownItems={resolveDropdownItems(inputs)}
          onCommitMessageChange={() => {}}
          onGenerate={() => {}}
          onCancelGenerate={() => {}}
          onFixCommitFailureWithAI={() => false}
          onFixPushFailureWithAI={() => false}
          onPrimaryAction={() => {}}
          onDropdownAction={() => {}}
        />
      </div>
    )
  }
})

export const commitBlockedNarrow = defineFixture({
  width: 220,
  render: () => (
    <div className="bg-sidebar px-3 py-2">
      <CommitNotices
        worktreeId="wt-1"
        groupId="group-1"
        commitError={PRE_COMMIT_HOOK_ERROR}
        commitFailureRecoveryPrompt="Fix pre-commit hook failure"
        pushRecovery={null}
        remoteActionError={null}
        generateError={null}
        sourceControlAiActionsVisible
        isFixingCommitFailureWithAI={false}
        isFixingPushFailureWithAI={false}
        onFixCommitFailureWithAI={() => false}
        onFixPushFailureWithAI={() => false}
        commitFailureSummary="Pre-commit hook failed."
        hasCommitFailureDetails
      />
    </div>
  )
})

export const commitBlockedNoAi = defineFixture({
  width: 310,
  render: () => (
    <div className="bg-sidebar px-3 py-2">
      <CommitNotices
        worktreeId="wt-1"
        groupId="group-1"
        commitError="fatal: unable to auto-detect email address (got 'dev@host.(none)')"
        commitFailureRecoveryPrompt={null}
        pushRecovery={null}
        remoteActionError={null}
        generateError={null}
        sourceControlAiActionsVisible={false}
        isFixingCommitFailureWithAI={false}
        isFixingPushFailureWithAI={false}
        onFixCommitFailureWithAI={() => false}
        onFixPushFailureWithAI={() => false}
        commitFailureSummary="fatal: unable to auto-detect email address (got 'dev@host.(none)')"
        hasCommitFailureDetails
      />
    </div>
  )
})
