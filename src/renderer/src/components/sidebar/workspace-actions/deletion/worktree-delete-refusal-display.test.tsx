// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const toastMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), dismiss: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

import { TooltipProvider } from '@/components/ui/tooltip'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { reconcileHostWorktreeRemovals } from '@/hooks/ipc-events/workspace-catalog/background-worktree-removal-bridge'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatArchiveHookFailure } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '../../../../../../shared/worktree/removal/nested-removal'
import {
  LOCKED_WORKTREE_REMOVAL_PREFIX,
  RUNNING_AGENT_SESSION_REMOVAL_PREFIX,
  SUBMODULE_REMOVAL_REFUSAL,
  WORKTREE_TEARDOWN_FORCE_HINT,
  type WorktreeForceDeleteReason
} from '../../../../../../shared/worktree/removal/removal'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { WorkspaceSpaceWorktreeRow } from '../../../status-bar/workspace-storage/table/workspace-space-worktree-row'
import { getWorkspaceSpaceDeleteState } from '../../../status-bar/workspace-storage/manager/workspace-space-state-resolution'
import type { WorkspaceSpaceDeleteState } from '../../../status-bar/workspace-storage/manager/workspace-space-manager-state-types'
import { DeleteWorktreeError } from './DeleteWorktreeError'
import { getDeleteWorktreeToastCopy, getSubmoduleRemovalRefusalCopy } from './delete-worktree-toast'
import { showDeleteWorktreeFailureToast } from './delete-worktree-failure-toast'
import {
  describeWorktreeDeleteError,
  getWorktreeDeleteErrorToShow,
  resolveWorktreeDeleteDialogError
} from './worktree-delete-error-display'

const PATH = '/repo1-feature'
const ID = `repo1::${PATH}`
const LEAD = ' Branches kept after nested deletions: '
const t: Translate = translate

function refusal(worktreeId = ID): string {
  return `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} ${worktreeId} — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`
}

function archiveText(output: string): string {
  return formatArchiveHookFailure({ worktreePath: PATH, outcome: 'exited', exitCode: 1, output })
}

type Row = WorkspaceSpaceDeleteState & { lockReason?: string | null }

function ownSessionRow(error: string): Row {
  return {
    isDeleting: false,
    error,
    canForceDelete: true,
    forceDeleteReason: 'running-agent-session',
    sessionRefusal: true,
    attemptId: 3
  }
}

function ownArchiveRow(error: string): Row {
  return {
    isDeleting: false,
    error,
    canForceDelete: false,
    forceDeleteReason: null,
    canWaiveArchiveHook: true,
    attemptId: 4
  }
}

function tokenlessRow(error: string, reason: WorktreeForceDeleteReason | null = null): Row {
  return { isDeleting: false, error, canForceDelete: reason !== null, forceDeleteReason: reason }
}

function dialog(row: Row | undefined, removalError?: string) {
  return resolveWorktreeDeleteDialogError({
    isMainWorktree: false,
    isBatchDelete: false,
    detachError: null,
    worktree: removalError ? { removalError } : {},
    deleteState: row,
    t
  })
}

function renderDialogError(row: Row | undefined, removalError?: string): string {
  const resolved = dialog(row, removalError)
  const { container } = render(resolved ? <DeleteWorktreeError {...resolved} /> : <div />)
  return container.textContent ?? ''
}

const spaceWorktree: WorkspaceSpaceWorktree = {
  worktreeId: ID,
  repoId: 'repo1',
  repoDisplayName: 'Repo 1',
  repoPath: '/repo1',
  displayName: 'feature',
  path: PATH,
  branch: 'feature',
  isMainWorktree: false,
  isRemote: false,
  isSparse: false,
  canDelete: true,
  lastActivityAt: 0,
  status: 'ok',
  error: null,
  scannedAt: 0,
  sizeBytes: 0,
  reclaimableBytes: 0,
  skippedEntryCount: 0,
  topLevelItems: [],
  omittedTopLevelItemCount: 0,
  omittedTopLevelSizeBytes: 0
}

function renderSpaceRow(row: Row): string {
  const noop = () => {}
  const { container } = render(
    <TooltipProvider>
      <WorkspaceSpaceWorktreeRow
        worktree={spaceWorktree}
        selected={false}
        inspected={false}
        decisionDetails={{
          isActive: false,
          canOpenWorkspace: true,
          terminalTabCount: 0,
          liveTerminalCount: 0,
          activeAgentCount: 0,
          openEditorFileCount: 0,
          dirtyEditorBufferCount: 0,
          browserTabCount: 0,
          changedFileCount: 0,
          branchStatus: null,
          reviewLabel: null,
          issueLabel: null,
          issueCacheKey: null,
          linearIssueLabel: null
        }}
        deleteState={row}
        onToggleSelected={noop}
        onInspect={noop}
        onOpenWorkspace={noop}
        onDelete={noop}
        onForceDelete={noop}
      />
    </TooltipProvider>
  )
  return container.textContent ?? ''
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('dialog keeps this attempt’s action only while the listing echoes its refusal', () => {
  it.each([
    ['no listing', refusal(), undefined, true],
    ['an exact echo', refusal(), refusal(), true],
    ['a one-branch echo', `${refusal()}${LEAD}feat-a.`, refusal(), true],
    ['a several-branch echo', `${refusal()}${LEAD}feat-a, feat-b.`, refusal(), true],
    ['a Unicode-branch echo', `${refusal()}${LEAD}feat a.`, refusal(), true],
    ['a different listing', refusal(), 'Failed to delete worktree at /repo1-feature.', false],
    ['a truncated listing', refusal(), refusal().slice(0, -12), false],
    ['an empty branch list', `${refusal()}${LEAD}`, refusal(), false],
    ['no final period', `${refusal()}${LEAD}feat-a`, refusal(), false],
    ['extra prose after the period', `${refusal()}${LEAD}feat-a. More.`, refusal(), false]
  ])('%s', (_name, own, listed, keeps) => {
    const resolved = dialog(ownSessionRow(own), listed)
    expect(resolved).toEqual(
      keeps
        ? {
            message: own,
            rawMessage: own,
            canForceDelete: true,
            forceDeleteReason: 'running-agent-session',
            sessionRefusal: true,
            archiveRefusal: false
          }
        : {
            message: listed,
            rawMessage: listed,
            canForceDelete: false,
            forceDeleteReason: null,
            sessionRefusal: false,
            archiveRefusal: false
          }
    )
  })

  it('offers no action for a listing-only error', () => {
    expect(dialog(undefined, refusal())).toMatchObject({
      canForceDelete: false,
      forceDeleteReason: null
    })
  })
})

describe('a decided refusal keeps its text raw on every surface', () => {
  const submodulePath = `/repo1/${SUBMODULE_REMOVAL_REFUSAL}`
  const sessionWithSubmodulePath = refusal(`repo1::${submodulePath}`)

  it('shows a session refusal whose path names submodules as session text', () => {
    expect(describeWorktreeDeleteError(sessionWithSubmodulePath, t, { sessionRefusal: true })).toBe(
      sessionWithSubmodulePath
    )
    expect(describeWorktreeDeleteError(sessionWithSubmodulePath, t)).toBe(
      getSubmoduleRemovalRefusalCopy(t)
    )
    const spaceText = renderSpaceRow(ownSessionRow(sessionWithSubmodulePath))
    expect(spaceText).toContain(sessionWithSubmodulePath)
    expect(spaceText).not.toContain(getSubmoduleRemovalRefusalCopy(t))
  })

  it.each([
    ['timeout and connection text', 'request timed out; connection interrupted'],
    ['a lock line', `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: busy`],
    ['a submodule refusal', SUBMODULE_REMOVAL_REFUSAL],
    ['the nested marker', `${NESTED_WORKTREE_REMOVAL_PREFIX} ${PATH}/child`]
  ])('an own archive refusal whose output holds %s', (_name, output) => {
    const text = archiveText(output)
    const row = ownArchiveRow(text)
    expect(getWorktreeDeleteErrorToShow({}, row, t)).toBe(text)
    expect(dialog(row)).toEqual({
      message: text,
      rawMessage: text,
      canForceDelete: false,
      forceDeleteReason: null,
      sessionRefusal: false,
      archiveRefusal: true
    })
    expect(renderDialogError(row)).toBe(text)
    expect(renderSpaceRow(row)).toContain(text)
    expect(
      getDeleteWorktreeToastCopy('feature', null, text, 'busy', { archiveRefusal: true })
    ).toEqual({
      title: 'Failed to delete workspace feature',
      description: text,
      isDestructive: true
    })
    showDeleteWorktreeFailureToast({
      error: text,
      canForceDelete: false,
      forceDeleteReason: null,
      canWaiveArchiveHook: true,
      onViewChanges: () => {},
      onForceDelete: () => {},
      onDeleteAnyway: () => {},
      worktreeId: ID,
      worktreeName: 'feature',
      nestedRemovalTarget: { id: ID, executionHostId: null }
    })
    const options: unknown = toastMock.error.mock.calls[0]?.[1]
    expect(options).toHaveProperty('description.props.nestedRemovalTarget', undefined)
    expect(options).toHaveProperty('description.props.canWaiveArchiveHook', true)
  })

  it('shows a host-listed archive refusal raw with no action', () => {
    const listed = archiveText(SUBMODULE_REMOVAL_REFUSAL)
    expect(getWorktreeDeleteErrorToShow({ removalError: listed }, undefined, t)).toBe(listed)
    expect(dialog(undefined, listed)).toEqual({
      message: listed,
      rawMessage: listed,
      canForceDelete: false,
      forceDeleteReason: null,
      sessionRefusal: false,
      archiveRefusal: true
    })
    expect(renderDialogError(undefined, listed)).toBe(listed)
    // The bridge mirrors a listed failure into a tokenless store row; Space Manager reads that row.
    const store = createTestStore()
    const listing = (removalError?: string) =>
      store.setState({
        worktreesByRepo: {
          repo1: [
            makeWorktree({
              id: ID,
              repoId: 'repo1',
              path: PATH,
              hostId: 'local',
              ...(removalError ? { removalError } : {})
            })
          ]
        }
      })
    listing(listed)
    reconcileHostWorktreeRemovals(store)
    const mirrored = getWorkspaceSpaceDeleteState(
      { worktreeId: ID, executionHostId: 'local' },
      store.getState().deleteStateByWorktreeId,
      false
    )
    expect(mirrored).toMatchObject({ isDeleting: false, error: listed, canForceDelete: false })
    expect(mirrored?.attemptId).toBeUndefined()
    expect(renderSpaceRow(mirrored!)).toContain(listed)
    // Release the bridge's module-level tracking once the host stops listing the failure.
    listing()
    reconcileHostWorktreeRemovals(store)
    expect(store.getState().deleteStateByWorktreeId).toEqual({})
  })

  it('formats a lock failure normally when its path holds the archive prefix', () => {
    const text = `Failed to delete worktree at /repo1/Archive hook failed for worktree: x. ${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: busy. Run git worktree unlock <worktree-path> from its repository, then retry deletion.`
    const row = tokenlessRow(text)
    expect(dialog(row)).toMatchObject({ archiveRefusal: false, canForceDelete: false })
    expect(renderDialogError(row)).toContain(
      'Locked by Git (busy). Run git worktree unlock <worktree-path>, then retry.'
    )
    expect(getDeleteWorktreeToastCopy('feature', null, text, 'busy').description).toBe(
      'This workspace is locked by Git. Git reported: busy. Run git worktree unlock <worktree-path> from its repository, then retry deletion.'
    )
  })

  it('formats a submodule refusal normally when its path holds the archive prefix', () => {
    const text = `Failed to delete worktree at /repo1/Archive hook failed for worktree: x. ${SUBMODULE_REMOVAL_REFUSAL}`
    const row = tokenlessRow(text, 'submodules')
    expect(dialog(row)).toMatchObject({
      message: getSubmoduleRemovalRefusalCopy(t),
      archiveRefusal: false,
      canForceDelete: true,
      forceDeleteReason: 'submodules'
    })
    expect(renderDialogError(row)).toContain(
      'Contains submodules. Force delete permanently removes their unpushed commits, local branches, and stashes.'
    )
  })
})

describe('session refusal toast', () => {
  it.each([
    [
      'live',
      'This workspace still has running agent sessions that Orca could not close, so it stopped before deleting any files. Force Delete will discard any work they hold.'
    ],
    [
      'unconfirmed',
      'Orca could not confirm every agent session in this workspace has closed, so it stopped before deleting any files. Use Force Delete to remove it anyway.'
    ]
  ] as const)('uses the %s copy even when the path holds a lock marker', (observation, copy) => {
    const text = refusal(`repo1::/repo1/${LOCKED_WORKTREE_REMOVAL_PREFIX}`)
    expect(
      getDeleteWorktreeToastCopy('feature', 'running-agent-session', text, null, {
        sessionRefusal: true,
        sessionObservation: observation
      }).description
    ).toBe(copy)
  })

  it('offers no nested action for a validated refusal under a stop waiver', () => {
    const text = refusal(`repo1::/repo1/${NESTED_WORKTREE_REMOVAL_PREFIX}`)
    showDeleteWorktreeFailureToast({
      error: text,
      canForceDelete: false,
      forceDeleteReason: null,
      sessionRefusal: true,
      onViewChanges: () => {},
      onForceDelete: () => {},
      onDeleteAnyway: () => {},
      worktreeId: ID,
      worktreeName: 'feature',
      nestedRemovalTarget: { id: ID, executionHostId: null }
    })
    const options: unknown = toastMock.error.mock.calls[0]?.[1]
    expect(options).toHaveProperty('description.props.nestedRemovalTarget', undefined)
  })
})
