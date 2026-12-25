import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { UncommittedEntryRow } from './uncommitted-entry-row'

const entries: GitStatusEntry[] = [
  {
    path: 'src/billing/ledger.ts',
    status: 'modified',
    area: 'unstaged',
    conflictKind: 'both_modified',
    conflictStatus: 'unresolved'
  },
  {
    path: 'src/billing/reconcile-long-statement-name.test.ts',
    status: 'modified',
    area: 'unstaged',
    conflictKind: 'deleted_by_them',
    conflictStatus: 'unresolved'
  },
  {
    path: 'src/billing/invoice.ts',
    status: 'modified',
    area: 'unstaged',
    conflictKind: 'both_modified',
    conflictStatus: 'resolved_locally'
  },
  {
    path: 'src/billing/refund.ts',
    status: 'modified',
    area: 'staged',
    conflictKind: 'both_modified',
    conflictStatus: 'resolved_locally'
  },
  { path: 'README.md', status: 'modified', area: 'unstaged', added: 3, removed: 1 }
]

// The fixture frame pads 16px per side; the widths below are the panel's own.
function at(width: number) {
  return defineFixture({
    width: width + 32,
    render: () => (
      <div className="flex flex-col bg-sidebar text-foreground">
        {entries.map((entry) => (
          <UncommittedEntryRow
            key={entry.path}
            entryKey={entry.path}
            entry={entry}
            currentWorktreeId="fixture-workspace"
            worktreePath="/workspace/ledger"
            onRevealInExplorer={() => {}}
            onOpen={() => {}}
            onStage={async () => {}}
            onResolveConflict={async () => {}}
            onUnstage={async () => {}}
            onDiscard={() => {}}
            commentCount={0}
          />
        ))}
      </div>
    )
  })
}

export const conflicts340 = at(340)
export const conflicts220 = at(220)
