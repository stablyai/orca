import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitArea } from './commit-area'
import { IDLE_COMMIT_AREA } from './commit-area-fixture-props'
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

const UNKNOWN_AUTHOR_ERROR = `fatal: unable to auto-detect email address (got 'dev@host.(none)')
Please tell me who you are.`

const BLOCKED_BY_HOOK = {
  ...IDLE_COMMIT_AREA.notices,
  commitError: PRE_COMMIT_HOOK_ERROR,
  commitFailureFix: {
    ...IDLE_COMMIT_AREA.notices.commitFailureFix,
    prompt: 'Fix pre-commit hook failure'
  },
  recoveryAgent: { ...IDLE_COMMIT_AREA.notices.recoveryAgent, enabled: true, groupId: 'group-1' }
}

export const longGenerateError = defineFixture({
  width: 320,
  render: () => <CommitNotices {...IDLE_COMMIT_AREA.notices} generateError={LONG_GENERATE_ERROR} />,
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
          {...IDLE_COMMIT_AREA}
          commitMessage="fix: tighten recovery notice layout"
          readiness={{ ...IDLE_COMMIT_AREA.readiness, stagedCount: 2 }}
          generator={{ ...IDLE_COMMIT_AREA.generator, enabled: true, agentConfigured: true }}
          primaryAction={resolveCommitAreaPrimaryAction(inputs)}
          dropdownItems={resolveDropdownItems(inputs)}
          notices={BLOCKED_BY_HOOK}
        />
      </div>
    )
  }
})

export const commitBlockedNarrow = defineFixture({
  width: 220,
  render: () => (
    <div className="bg-sidebar px-3 py-2">
      <CommitNotices {...BLOCKED_BY_HOOK} />
    </div>
  )
})

export const commitBlockedNoAi = defineFixture({
  width: 310,
  render: () => (
    <div className="bg-sidebar px-3 py-2">
      <CommitNotices {...IDLE_COMMIT_AREA.notices} commitError={UNKNOWN_AUTHOR_ERROR} />
    </div>
  )
})
