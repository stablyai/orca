// A worktree scan that leaves a workspace out (its drive is away) proves no removal, so its unsaved texts stay saved.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { windowViewRecordOf } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { registerHostCatalogHandlers } from '../../ipc/worktrees/listing/register-host-catalog-handlers'
import { Store } from '../loading-store/store'
import {
  forgetWorkspacesRemovedInOrca,
  withWorkspacesRemovedInOrca
} from '../../workspaces/removal/workspaces-removed-in-orca'
import { withAbsenceReasons } from '../../workspaces/removal/listing-absence-reasons'
import { removeWorktreeMetaRow } from '../host-qualified-worktree-meta'
import { onOwnershipItemGone } from '../window-ownership-item-gone'
import { windowViewPatchForMain } from '../window-save-view'
import { dropWorkspacesTheListingInvalidates } from './invalid-workspace-layout-purge'
import { forgettableWaitingTexts, withoutRecoveredTexts } from './missing-workspace-unsaved-texts'

const AWAY = 'repo::/srv/away'
const row = {
  filePath: '/srv/away/a.txt',
  relativePath: 'a.txt',
  worktreeId: AWAY,
  language: 'plaintext',
  dirtyDraftContent: 'typed'
}
const sessionWithText = (...files: PersistedOpenFile[]) => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: { [AWAY]: files.length > 0 ? files : [row] }
})
const emptyScan: DetectedWorktreeListResult = {
  repoId: 'repo',
  repoKind: 'git',
  authoritative: true,
  source: 'git',
  catalogVersion: { epoch: '1', sequence: 1 },
  worktrees: []
}
const ownershipGone = vi.fn()
let profileDir: string
let store: Store

function openStore(
  hostId: ExecutionHostId,
  file: PersistedOpenFile = row,
  skipLayoutOwnerLoadRepairs = true
): void {
  const state = getDefaultPersistedState(profileDir)
  state.repos = [
    {
      id: 'repo',
      path: '/srv/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 1,
      executionHostId: hostId,
      ...(hostId === 'local' ? {} : { connectionId: 'box' })
    }
  ]
  const session = sessionWithText(file)
  if (hostId === 'local') {
    state.workspaceSession = session
  } else {
    state.workspaceSessionsByHostId = { [hostId]: session }
  }
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  store = new Store({
    dataFile: join(profileDir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => state },
    skipLayoutOwnerLoadRepairs
  })
  store.setWorktreeMeta(hostWorktreeTarget({ id: AWAY, hostId }), { displayName: 'away' })
}

const scanLeavesOut = () => dropWorkspacesTheListingInvalidates(store, emptyScan)

/** A window's save on layouts main owns: its drafts go into the files main holds. */
function windowSaves(hostId: ExecutionHostId, ...files: PersistedOpenFile[]): void {
  const view = windowViewRecordOf(
    hostId,
    { ...getDefaultWorkspaceSession(), openFilesByWorktree: { [AWAY]: files } },
    [AWAY]
  )
  const { patch } = windowViewPatchForMain(store.getWorkspaceSession(hostId), {}, hostId, view)
  store.parts.sessionSnapshots.setWorkspaceSession(
    { ...store.getWorkspaceSession(hostId), ...patch },
    hostId
  )
}

const savedTexts = (hostId: ExecutionHostId) =>
  store
    .getWorkspaceSession(hostId)
    .openFilesByWorktree?.[AWAY]?.map(({ dirtyDraftContent }) => dirtyDraftContent)

beforeEach(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'missing-texts-'))
  installFakeAppEnvironment({ getPath: () => profileDir })
})
afterEach(async () => {
  await store.freezeWritesAsync()
  rmSync(profileDir, { recursive: true, force: true })
})

it.each(['ssh:box', 'local'] as const)(
  'keeps the texts when a scan of %s leaves the workspace out',
  (hostId) => {
    openStore(hostId)
    expect(savedTexts(hostId)).toEqual(['typed'])
    const stopListening = onOwnershipItemGone(ownershipGone)
    scanLeavesOut()
    expect(savedTexts(hostId)).toEqual(['typed'])
    // The window showing the workspace keeps it, so no other window recovers a second copy.
    expect(ownershipGone).not.toHaveBeenCalled()
    stopListening()

    const saved = store.getWorkspaceSession(hostId)
    scanLeavesOut()
    expect(store.getWorkspaceSession(hostId)).toBe(saved)
  }
)

it.each(['ssh:box', 'local'] as const)(
  'takes what the window of %s types last, and lets go of a text it recovered',
  (hostId) => {
    openStore(hostId)
    scanLeavesOut()
    windowSaves(hostId, { ...row, dirtyDraftContent: 'typed later' })
    expect(savedTexts(hostId)).toEqual(['typed later'])
    windowSaves(hostId)
    scanLeavesOut()
    expect(savedTexts(hostId)).toBeUndefined()
  }
)

it.each(['ssh:box', 'local'] as const)(
  'drops the texts of a workspace of %s that was removed in Orca, whenever a scan leaves it out',
  (hostId) => {
    openStore(hostId)
    scanLeavesOut()
    removeWorktreeMetaRow(store, AWAY, hostId)
    expect(savedTexts(hostId)).toBeUndefined()

    // A window that still showed it saves once more, then the scan arrives.
    store.parts.sessionSnapshots.setWorkspaceSession(sessionWithText(), hostId)
    scanLeavesOut()
    expect(savedTexts(hostId)).toBeUndefined()
    const listing = withWorkspacesRemovedInOrca(hostId, { ...emptyScan })
    expect(listing.removedInOrca).toEqual([AWAY])
    forgetWorkspacesRemovedInOrca(hostId, [AWAY])
  }
)

it.each(['ssh:box', 'local'] as const)(
  'drops the texts of a workspace of %s that went missing, when it is removed after a restart',
  (hostId) => {
    // As the last run saved it: this run has no scan or removal to go by.
    openStore(hostId, { ...row, workspaceMissing: true, fromProjectMove: true })
    scanLeavesOut()
    expect(savedTexts(hostId)).toEqual(['typed'])
    removeWorktreeMetaRow(store, AWAY, hostId)
    expect(savedTexts(hostId)).toBeUndefined()
    windowSaves(hostId, row)
    scanLeavesOut()
    expect(savedTexts(hostId)).toBeUndefined()
    forgetWorkspacesRemovedInOrca(hostId, [AWAY])
  }
)

function windowForgets(): unknown {
  const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
  registerHostCatalogHandlers({ store }, { handle: (name, handler) => handlers.set(name, handler) })
  return Reflect.apply(handlers.get('worktrees:forgetRemovedForExecutionHost')!, undefined, [
    undefined,
    { repoId: 'repo', executionHostId: 'ssh:box', worktreeIds: [AWAY] }
  ])
}

it('keeps the texts when the window forgets a workspace that a scan left out', () => {
  openStore('ssh:box')
  expect(windowForgets()).toEqual({ forgottenWorktreeIds: [AWAY] })
  expect(savedTexts('ssh:box')).toEqual(['typed'])
})

it.each([['typed'], [undefined]])(
  'takes a first text (%s) that the window saves after two scans, and drops the file without one at the next start',
  (dirtyDraftContent) => {
    const hostId = 'ssh:box'
    openStore(hostId, { ...row, dirtyDraftContent: undefined })
    store.parts.sessionSnapshots.setWorkspaceSession(
      {
        ...store.getWorkspaceSession(hostId),
        unifiedTabs: {
          [AWAY]: [
            {
              id: 'tab',
              entityId: row.filePath,
              groupId: 'group',
              worktreeId: AWAY,
              contentType: 'editor',
              label: 'a.txt',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        tabGroups: {
          [AWAY]: [{ id: 'group', worktreeId: AWAY, activeTabId: 'tab', tabOrder: ['tab'] }]
        }
      },
      hostId
    )
    scanLeavesOut()
    windowForgets()
    scanLeavesOut()
    const waiting = store.getWorkspaceSession(hostId)
    scanLeavesOut()
    expect(store.getWorkspaceSession(hostId)).toBe(waiting)
    if (dirtyDraftContent) {
      windowSaves(hostId, { ...row, dirtyDraftContent, workspaceMissing: true })
    }
    scanLeavesOut()
    expect(savedTexts(hostId)).toEqual([dirtyDraftContent])
    const [saved] = store.getWorkspaceSession(hostId).openFilesByWorktree![AWAY]!
    openStore(hostId, saved, false)
    expect(savedTexts(hostId)).toEqual(dirtyDraftContent && [dirtyDraftContent])
  }
)

it('marks each of two texts of one file, and names an archived workspace to the windows', () => {
  openStore('local', { ...row, strandedDrafts: [{ ...row, dirtyDraftContent: 'other' }] })
  scanLeavesOut()
  expect(store.getWorkspaceSession('local').openFilesByWorktree?.[AWAY]).toMatchObject([
    {
      dirtyDraftContent: 'typed',
      workspaceMissing: true,
      strandedDrafts: [{ dirtyDraftContent: 'other', workspaceMissing: true }]
    }
  ])
  store.setWorktreeMeta(hostWorktreeTarget({ id: AWAY, hostId: 'local' }), {
    isArchived: true,
    archivedCheckout: { branch: 'away', archivedAt: 1 }
  })
  expect(withAbsenceReasons(store, store.getRepos()[0]!, emptyScan).archivedInOrca).toEqual([AWAY])
})

it('forgets only the texts that were recovered, and none a tab still shows', () => {
  const missing = { ...row, fromProjectMove: true as const, workspaceMissing: true as const }
  const { fromProjectMove: _moved, ...waiting } = missing
  const both = { ...missing, strandedDrafts: [{ ...waiting, dirtyDraftContent: 'other' }] }
  const recovered = [{ worktreeId: AWAY, filePath: row.filePath, content: 'typed' }]
  expect(withoutRecoveredTexts(sessionWithText(both), recovered)?.openFilesByWorktree).toEqual({
    [AWAY]: [{ ...missing, dirtyDraftContent: 'other' }]
  })

  const shown = {
    ...sessionWithText({ ...row, strandedDrafts: both.strandedDrafts }),
    unifiedTabs: {
      [AWAY]: [
        {
          id: 'tab',
          entityId: row.filePath,
          groupId: 'group',
          worktreeId: AWAY,
          contentType: 'editor' as const,
          label: 'a.txt',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  }
  const other = { ...recovered[0]!, content: 'other' }
  expect(withoutRecoveredTexts(shown, [...recovered, other])?.openFilesByWorktree).toEqual({
    [AWAY]: [row]
  })
})

it('keeps the waiting copy until its new file is saved with the same text', () => {
  const waiting = { ...row, fromProjectMove: true as const, workspaceMissing: true as const }
  const canForget = (nowIn: typeof row, ...saved: PersistedOpenFile[]) =>
    forgettableWaitingTexts(
      [{ session: sessionWithText(waiting, ...saved), isFenced: false }],
      [
        {
          worktreeId: AWAY,
          filePath: row.filePath,
          content: 'typed',
          nowIn: { worktreeId: AWAY, filePath: nowIn.filePath, content: 'typed' }
        }
      ]
    )[0]
  const newFile = { ...row, filePath: '/srv/away/new.md', relativePath: 'new.md' }
  expect(canForget(newFile, newFile)).toBe(true)
  expect(canForget(newFile, { ...newFile, dirtyDraftContent: 'older' })).toBe(false)
  expect(canForget(newFile, { ...newFile, filePath: '/srv/away/other.md' })).toBe(false)
  // At the path of the waiting copy, that copy is no proof of the new file.
  expect(canForget(row)).toBe(false)
})

it('keeps the texts of a workspace added again after its removal in Orca', () => {
  openStore('local')
  removeWorktreeMetaRow(store, AWAY, 'local')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only the ids of a scan's rows
  const listed = [{ id: AWAY }] as DetectedWorktreeListResult['worktrees']
  dropWorkspacesTheListingInvalidates(store, { ...emptyScan, worktrees: listed })
  store.parts.sessionSnapshots.setWorkspaceSession(sessionWithText(), 'local')
  scanLeavesOut()
  expect(savedTexts('local')).toEqual(['typed'])
})
