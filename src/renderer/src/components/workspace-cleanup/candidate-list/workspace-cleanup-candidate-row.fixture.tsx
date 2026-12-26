import { defineFixture } from '@/component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { CandidateRow } from './workspace-cleanup-candidate-row'

// Why: a Windows delete error has no break points, so a narrow cleanup row clips the path.
const DELETE_ERROR =
  'Failed to delete worktree at C:\\Users\\alex\\src\\acme_platform\\services\\billing_reconciliation_worker\\packages\\ledger_snapshots\\worktrees\\feature_invoice_export.'

const candidate: WorkspaceCleanupCandidate = {
  worktreeId: 'repo-1::C:\\Users\\alex\\src\\feature_invoice_export',
  repoId: 'repo-1',
  repoName: 'ledger',
  connectionId: null,
  displayName: 'feature_invoice_export',
  branch: 'feature_invoice_export',
  path: 'C:\\Users\\alex\\src\\feature_invoice_export',
  reasons: ['merged'],
  blockers: [],
  lastActivityAt: 0,
  localContext: {
    terminalTabCount: 0,
    cleanEditorTabCount: 0,
    browserTabCount: 0,
    diffCommentCount: 0,
    newestDiffCommentAt: null
  },
  git: {
    clean: true,
    upstreamAhead: 0,
    upstreamBehind: 0,
    checkedAt: 0
  },
  fingerprint: 'fp-1'
}

export const longDeleteError = defineFixture({
  width: 420,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <CandidateRow
      row={{
        candidate,
        identity: candidate.worktreeId,
        searchText: 'feature_invoice_export ledger',
        presets: new Set(['all', 'merged']),
        reason: 'merged',
        locked: false
      }}
      now={0}
      selected={false}
      failure={{
        worktreeId: candidate.worktreeId,
        displayName: candidate.displayName,
        message: DELETE_ERROR
      }}
      onToggleSelected={() => {}}
      onDeleteAnyway={() => {}}
    />
  ),
  interact: (frame) => {
    const message = frame.querySelector('.text-destructive > span')
    const line = message?.parentElement
    if (!message || !line) {
      throw new Error('cleanup failure message did not render')
    }
    const messageRight = message.getBoundingClientRect().right
    const lineRight = line.getBoundingClientRect().right
    if (messageRight > lineRight + 1) {
      throw new Error(`cleanup failure overflows the row: ${messageRight}/${lineRight}px`)
    }
  }
})
