import { describe, expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { needsWorkspaceCleanupRemovalApproval } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { DAY, FACET_NOW, makeFacetCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import {
  buildWorkspaceCleanupPickRows,
  getLiveWorkspaceCleanupConfirmCandidates,
  isWorkspaceCleanupBulkExcluded,
  pruneWorkspaceCleanupSelection,
  queryWorkspaceCleanupPickRows,
  toggleWorkspaceCleanupShownSelection,
  WORKSPACE_CLEANUP_PRESETS
} from './workspace-cleanup-presets'

const CLEAN_GIT = { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: FACET_NOW }
function make(name: string, overrides: Partial<WorkspaceCleanupCandidate> = {}) {
  return makeFacetCandidate({
    worktreeId: `repo-1::/repo/${name}`,
    path: `/repo/${name}`,
    displayName: name,
    branch: `refs/heads/${name}`,
    lastActivityAt: FACET_NOW - DAY,
    ...overrides
  })
}
const id = getWorkspaceCleanupCandidateIdentity

const fresh = make('fresh')
const idle = make('idle', { lastActivityAt: FACET_NOW - 30 * DAY })
const merged = make('merged', {
  git: { ...CLEAN_GIT, merge: { headInDefaultBranch: true, aheadOfDefault: 1 } }
})
const dirty = make('dirty', { git: { ...CLEAN_GIT, clean: false, dirtyFileCount: 2 } })
const unpushed = make('unpushed', { git: { ...CLEAN_GIT, upstreamAhead: 1 } })
const ignoredFiles = make('ignored-files', { blockers: ['ignored-files'] })
const draft = make('draft', { blockers: ['dirty-editor-buffer'] })
const dismissed = make('dismissed', { blockers: ['dismissed'] })
const botHeld = make('bot-held', { blockers: ['bot-work-active'] })
const mainCheckout = make('main', { blockers: ['main-worktree'] })
const ALL = [
  fresh,
  idle,
  merged,
  dirty,
  unpushed,
  ignoredFiles,
  draft,
  dismissed,
  botHeld,
  mainCheckout
]
const rows = buildWorkspaceCleanupPickRows(ALL, FACET_NOW)
const presetsOf = (name: string): string[] =>
  [...(rows.find((row) => row.candidate.displayName === name)?.presets ?? [])].sort()

describe('workspace cleanup presets', () => {
  it('lists only deletable rows, oldest activity first', () => {
    expect(rows.map((row) => row.candidate.displayName)).not.toContain('main')
    expect(rows[0].candidate.displayName).toBe('idle')
  })

  it("locks a stopped distro's row only when nothing else holds it", () => {
    const built = buildWorkspaceCleanupPickRows(
      [
        make('wsl-kept', { blockers: ['wsl-stopped'] }),
        make('wsl-main', { blockers: ['main-worktree', 'wsl-stopped'] })
      ],
      FACET_NOW
    )
    expect(built.map((row) => [row.candidate.displayName, row.locked])).toEqual([
      ['wsl-kept', true]
    ])
  })

  it('places each row in the presets its evidence supports', () => {
    expect(presetsOf('fresh')).toEqual(['all', 'clean'])
    expect(presetsOf('idle')).toEqual(['all', 'clean', 'idle'])
    expect(presetsOf('merged')).toEqual(['all', 'clean', 'merged'])
    expect(presetsOf('dirty')).toEqual(['all', 'changed'])
    expect(presetsOf('unpushed')).toEqual(['all', 'changed'])
    expect(presetsOf('ignored-files')).toEqual(['all', 'changed'])
  })

  it('never calls a workspace with an unsaved editor draft clean', () => {
    expect(presetsOf('draft')).toEqual(['all', 'changed'])
    expect(rows.find((row) => row.candidate === draft)?.reason).toBe('changed')
    expect(needsWorkspaceCleanupRemovalApproval(draft)).toBe(true)
  })

  it('shows unsaved work ahead of merged, idle and clean', () => {
    const [row] = buildWorkspaceCleanupPickRows(
      [
        make('busy', {
          lastActivityAt: FACET_NOW - 90 * DAY,
          git: {
            ...CLEAN_GIT,
            clean: false,
            merge: { headInDefaultBranch: true, aheadOfDefault: 1 }
          }
        })
      ],
      FACET_NOW
    )
    expect(row.reason).toBe('changed')
  })

  it.each(['', 'i', 'DIRTY', 'no-such-row'])('counts exactly the rows shown for "%s"', (query) => {
    for (const preset of WORKSPACE_CLEANUP_PRESETS) {
      const { shown, counts } = queryWorkspaceCleanupPickRows(rows, query, preset, false)
      expect(shown.length).toBe(counts[preset])
    }
  })

  it('finds a worktree whose macOS-stored (NFD) name is typed composed', () => {
    const built = buildWorkspaceCleanupPickRows([make('café-service'.normalize('NFD'))], FACET_NOW)
    expect(queryWorkspaceCleanupPickRows(built, 'café-service', 'all', false).shown).toHaveLength(1)
    expect(queryWorkspaceCleanupPickRows(built, 'cafe', 'all', false).shown).toHaveLength(1)
  })

  it('reverses the same rows for newest first', () => {
    const oldest = queryWorkspaceCleanupPickRows(rows, '', 'all', false).shown
    const newest = queryWorkspaceCleanupPickRows(rows, '', 'all', true).shown
    expect(newest).toEqual(oldest.toReversed())
  })
})

describe('workspace cleanup selection', () => {
  const shown = rows.map((row) => row.identity)
  const bulk = rows.filter((row) => !isWorkspaceCleanupBulkExcluded(row.candidate))
  const bulkIds = bulk.map((row) => row.identity)

  it('select-all skips ignored and bot-held rows', () => {
    const next = toggleWorkspaceCleanupShownSelection(new Set(), shown, bulkIds)
    expect(next.size).toBe(rows.length - 2)
    expect(next.has(id(dismissed))).toBe(false)
    expect(next.has(id(botHeld))).toBe(false)
  })

  it('a full box clears every shown tick, including manual ones', () => {
    const full = new Set([...bulkIds, id(dismissed)])
    expect(toggleWorkspaceCleanupShownSelection(full, shown, bulkIds).size).toBe(0)
  })

  it('clears when only excluded rows are shown and ticked', () => {
    const only = [id(dismissed)]
    expect(toggleWorkspaceCleanupShownSelection(new Set(only), only, []).size).toBe(0)
  })

  it('keeps ticks on rows another preset hides', () => {
    const hidden = new Set([id(dirty)])
    const mergedIds = queryWorkspaceCleanupPickRows(rows, '', 'merged', false).shown.map(
      (row) => row.identity
    )
    const afterSelect = toggleWorkspaceCleanupShownSelection(hidden, mergedIds, mergedIds)
    expect([...afterSelect].sort()).toEqual([id(dirty), id(merged)].sort())
    const afterClear = toggleWorkspaceCleanupShownSelection(afterSelect, mergedIds, mergedIds)
    expect([...afterClear]).toEqual([id(dirty)])
  })

  const prune = (
    selected: string[],
    candidates: WorkspaceCleanupCandidate[],
    options: { loading?: boolean; bulkPicked?: string[]; busy?: string[] } = {}
  ): string[] => [
    ...pruneWorkspaceCleanupSelection(new Set(selected), candidates, {
      loading: options.loading ?? false,
      bulkPicked: new Set(options.bulkPicked),
      isBusy: (identity) => (options.busy ?? []).includes(identity)
    })
  ]

  it('drops a tick whose workspace is gone, but not while a scan is still streaming', () => {
    expect(prune([id(fresh), id(dirty)], [fresh])).toEqual([id(fresh)])
    expect(prune([id(fresh), id(dirty)], [fresh], { loading: true })).toEqual([
      id(fresh),
      id(dirty)
    ])
  })

  it('drops a tick that became undeletable or is being deleted', () => {
    const offline = { ...fresh, blockers: ['ssh-disconnected' as const] }
    expect(prune([id(fresh)], [offline])).toEqual([])
    expect(prune([id(fresh)], [offline], { loading: true })).toEqual([])
    expect(prune([id(fresh)], [fresh], { busy: [id(fresh)] })).toEqual([])
  })

  it('keeps a select-all pick that gains a hold out of an open confirmation', () => {
    const confirming = [fresh, dirty]
    const selected = new Set([id(fresh), id(dirty)])
    const held = { ...fresh, blockers: ['bot-work-active' as const] }
    const confirmable = (bulkPicked: string[]): string[] =>
      getLiveWorkspaceCleanupConfirmCandidates(
        confirming,
        [held, dirty],
        pruneWorkspaceCleanupSelection(selected, [held, dirty], {
          loading: false,
          bulkPicked: new Set(bulkPicked),
          isBusy: () => false
        })
      ).map((candidate) => candidate.displayName)
    expect(confirmable([id(fresh), id(dirty)])).toEqual(['dirty'])
    // The stop-agents list narrows the same way, and empties when its only row is held.
    const stillSelected = pruneWorkspaceCleanupSelection(selected, [held, dirty], {
      loading: false,
      bulkPicked: new Set([id(fresh)]),
      isBusy: () => false
    })
    expect(getLiveWorkspaceCleanupConfirmCandidates([fresh], [dirty], stillSelected)).toEqual([])
    expect([...stillSelected]).toEqual([id(dirty)])
    // A row the person ticked themselves stays in the confirmation.
    expect(confirmable([])).toEqual(['fresh', 'dirty'])
  })

  it('drops a select-all pick that gains a hold, and keeps a manual tick', () => {
    const held = { ...fresh, blockers: ['bot-workspace-shared' as const] }
    expect(prune([id(fresh)], [held], { bulkPicked: [id(fresh)] })).toEqual([])
    expect(prune([id(fresh)], [held])).toEqual([id(fresh)])
    expect(prune([id(dismissed)], [dismissed])).toEqual([id(dismissed)])
  })
})
