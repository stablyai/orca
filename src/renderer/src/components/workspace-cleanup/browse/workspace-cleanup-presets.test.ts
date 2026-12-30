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
  toggleWorkspaceCleanupShownSelection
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

  it('never calls a workspace with an unsaved editor draft clean', () => {
    expect(presetsOf('draft')).toEqual(['all', 'changed'])
    expect(rows.find((row) => row.candidate === draft)?.reason).toBe('changed')
    expect(needsWorkspaceCleanupRemovalApproval(draft)).toBe(true)
  })

  it('folds Turkish, typographic and Greek text in search', () => {
    const cases = [
      ['İstanbul-service', 'istanbul'],
      ['istanbul-service', 'İstanbul'],
      ['Alex’s-mac', "alex's"],
      ['Όλυμπος', 'όλυμποσ']
    ]
    for (const [name, query] of cases) {
      const built = buildWorkspaceCleanupPickRows([make(name)], FACET_NOW)
      const shown = queryWorkspaceCleanupPickRows(built, query, 'all', false).shown
      expect.soft(shown.map((row) => row.candidate.displayName)).toEqual([name])
    }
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
})
