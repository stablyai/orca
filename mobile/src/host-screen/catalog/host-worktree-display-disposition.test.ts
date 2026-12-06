import { expect, it } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  buildSections,
  NO_PROJECT_SECTION_CATALOG
} from '../../worktree/workspace-list/workspace-list-sections'
import {
  hostCatalogCanProveEmpty,
  hostCatalogDependencies
} from '../workspace-list/host-catalog-dependencies'
import { hostSectionCounts } from '../workspace-list/host-section-counts'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { advanceHostWorktreeDisplay } from './host-worktree-display-disposition'
import type { HostWorktreeDisplay } from './host-worktree-display'

function row(name: string): Worktree {
  return {
    worktreeId: `seed::/${name}`,
    repoId: 'seed',
    repo: 'Seed',
    branch: 'main',
    displayName: name,
    path: `/${name}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}

const listing: WorktreeCatalogSnapshot['listing'] = {
  mode: 'paged',
  enumerated: 1,
  totalCount: 1,
  truncated: false,
  coverage: {
    current: ['local\0seed'],
    lastStored: [],
    unknown: [],
    registrations: [],
    overflow: false
  }
}
const recoveryRows = [row('recovered')]
function count(display: HostWorktreeDisplay): number | null | undefined {
  return hostSectionCounts({
    sections: buildSections(
      (_key, fallback) => fallback,
      display.rows,
      'name',
      NO_WORKSPACE_ROW_FILTERS,
      '',
      'none',
      new Set(),
      NO_PROJECT_SECTION_CATALOG
    ),
    display,
    dependencies: hostCatalogDependencies(display, undefined),
    feed: false
  }).get('all')
}

const snapshot = {
  value: {
    snapshotId: 'new',
    paged: { connection: 'epoch', runtimeId: 'runtime', scope: 'host-list' },
    worktrees: recoveryRows,
    listing
  },
  readAt: 2,
  restored: false
}
const owner = { hostId: 'seeded', connection: 'epoch', dataUpdateCount: 1, errorUpdateCount: 1 }
const failure = { code: 'page_limit_time', retryable: true }
const held: HostWorktreeDisplay = {
  rows: [row('held')],
  source: 'live',
  listing,
  readAt: 1,
  dataUpdateCount: 1
}

it('holds failure and recovery with their rows until the modal frees the latest answer', () => {
  const failedWhileOpen = advanceHostWorktreeDisplay({
    display: held,
    owner,
    modalOpen: true,
    disposition: { kind: 'failure', error: failure, background: false }
  })
  expect(failedWhileOpen.display).toBe(held)
  expect(count(failedWhileOpen.display)).toBe(1)
  const failedOnClose = advanceHostWorktreeDisplay({
    display: held,
    owner,
    modalOpen: false,
    disposition: { kind: 'failure', error: failure, background: false }
  }).display
  expect(failedOnClose).toMatchObject({ rows: held.rows, listing, failure })
  expect(count(failedOnClose)).toBeNull()

  const newOwner = { ...owner, dataUpdateCount: 2 }
  const queuedRecovery = {
    display: failedOnClose,
    owner: newOwner,
    modalOpen: true,
    snapshot,
    disposition: { kind: 'success' as const }
  }
  expect(advanceHostWorktreeDisplay(queuedRecovery).display).toBe(failedOnClose)
  expect(advanceHostWorktreeDisplay({ ...queuedRecovery, modalAnswer: owner }).display).toBe(
    failedOnClose
  )
  expect(
    advanceHostWorktreeDisplay({
      ...queuedRecovery,
      modalAnswer: { ...newOwner, connection: 'old-epoch' }
    }).display
  ).toBe(failedOnClose)
  for (const permission of [{ modalOpen: false }, { modalAnswer: newOwner }]) {
    const applied = advanceHostWorktreeDisplay({ ...queuedRecovery, ...permission })
    expect(applied.display).toMatchObject({ rows: recoveryRows, readAt: 2 })
    expect(applied.display.failure).toBeUndefined()
    expect(applied.admittedRows).toEqual(recoveryRows)
    expect(count(applied.display)).toBe(1)
  }
})

it('holds a modal-owned success if a later terminal reply supersedes it, and keeps W3 on live proof only', () => {
  const successOwner = { ...owner, dataUpdateCount: 2 }
  const terminal = { code: 'page_catalog_too_large', retryable: false }
  const next = {
    display: held,
    owner: { ...successOwner, errorUpdateCount: 2 },
    snapshot,
    disposition: { kind: 'failure' as const, error: terminal, background: true }
  }
  expect(
    advanceHostWorktreeDisplay({ ...next, modalOpen: true, modalAnswer: successOwner }).display
  ).toBe(held)
  const closed = advanceHostWorktreeDisplay({ ...next, modalOpen: false }).display
  expect(closed).toMatchObject({ rows: recoveryRows, listing, failure: terminal })
  expect(count(closed)).toBeNull()

  const retryableBackground = { kind: 'failure' as const, error: failure, background: true }
  expect(
    advanceHostWorktreeDisplay({
      display: held,
      owner,
      modalOpen: false,
      disposition: retryableBackground
    }).display
  ).toBe(held)
  expect(count(held)).toBe(1)
  const legacy = {
    ...held,
    source: 'legacy' as const,
    listing: { mode: 'legacy' as const, enumerated: 1, totalCount: 1, truncated: false }
  }
  const legacyFailure = advanceHostWorktreeDisplay({
    display: legacy,
    owner,
    modalOpen: false,
    disposition: retryableBackground
  }).display
  expect(legacyFailure.failure).toEqual(failure)
  expect(count(legacyFailure)).toBe(1)
  for (const source of ['legacy', 'live'] as const) {
    const display = {
      ...legacyFailure,
      source,
      rows: [],
      listing: { ...legacy.listing, totalCount: 0, enumerated: 0 }
    }
    expect(
      hostCatalogCanProveEmpty(
        display,
        hostCatalogDependencies(display, undefined),
        NO_WORKSPACE_ROW_FILTERS,
        false
      )
    ).toBe(false)
  }
})
