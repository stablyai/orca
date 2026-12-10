import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  appendDeletedWorkspaceFolderTombstone,
  DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS,
  MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES,
  normalizeDeletedWorkspaceFolderTombstones,
  type DeletedWorkspaceFolderTombstone
} from '../../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import { removedWorktreeIdentity } from '../../../persistence/worktree-meta-host-identity'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { recordDeletedWorkspaceTombstoneFromLifecycle } from './deleted-workspace-tombstones'

const NOW = Date.parse('2026-02-01T12:00:00.000Z')
const REMOVED_AT = NOW - 2 * 3600_000

describe('deleted workspace tombstones', () => {
  it('records local deletes with prior paths and skips remote and WSL deletes', () => {
    let tombstones: DeletedWorkspaceFolderTombstone[] = []
    const store = partialRuntimeStore({
      getWorktreeMeta: (id) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only hostId, priorWorktreeIds and archivedCheckout are read.
        ({
          'r1::/ws/moved-new': {
            hostId: LOCAL_EXECUTION_HOST_ID,
            priorWorktreeIds: ['r1::/ws/moved-old']
          },
          'r1::/ws/archived': { hostId: LOCAL_EXECUTION_HOST_ID, archivedCheckout: {} }
        })[id] as ReturnType<ReturnType<typeof partialRuntimeStore>['getWorktreeMeta']>,
      recordDeletedWorkspaceFolder: (entry, now, options) => {
        tombstones = appendDeletedWorkspaceFolderTombstone(tombstones, entry, now, options)
      }
    })
    const record = (event: Parameters<typeof recordDeletedWorkspaceTombstoneFromLifecycle>[1]) =>
      recordDeletedWorkspaceTombstoneFromLifecycle(store, event, REMOVED_AT)

    expect(
      record({ kind: 'removed', worktreeId: 'r1::/ws/flat', path: '/ws/flat', hostId: 'local' })
    ).toBe(true)
    const movedIdentity = removedWorktreeIdentity(
      store,
      'r1::/ws/moved-new',
      LOCAL_EXECUTION_HOST_ID
    )
    expect(movedIdentity.priorPaths).toEqual(['/ws/moved-old'])
    expect(
      record({
        kind: 'removed',
        worktreeId: 'r1::/ws/moved-new',
        path: '/ws/moved-new',
        ...movedIdentity
      })
    ).toBe(true)
    expect(
      record({
        kind: 'removed',
        worktreeId: 'r1::/remote/ws',
        path: '/remote/ws',
        hostId: 'ssh:box'
      })
    ).toBe(false)
    expect(
      record({
        kind: 'removed',
        worktreeId: 'r1:://wsl.localhost/Ubuntu/ws',
        path: '\\\\wsl.localhost\\Ubuntu\\ws',
        hostId: 'local'
      })
    ).toBe(false)
    expect(
      record({
        kind: 'removed',
        worktreeId: 'r1::ext-wsl',
        path: '//?/UNC/wsl.localhost/Ubuntu/ws',
        hostId: 'local'
      })
    ).toBe(false)
    expect(tombstones).toEqual([
      { path: '/ws/flat', worktreeId: 'r1::/ws/flat', removedAt: REMOVED_AT },
      {
        path: '/ws/moved-new',
        priorPaths: ['/ws/moved-old'],
        worktreeId: 'r1::/ws/moved-new',
        removedAt: REMOVED_AT
      }
    ])

    // A replayed removal keeps the first removedAt and prior paths; an archive records nothing.
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        {
          kind: 'removed',
          worktreeId: 'r1::/ws/moved-new',
          path: '/ws/moved-new',
          hostId: 'local',
          isReplay: true
        },
        NOW
      )
    ).toBe(true)
    // A replayed archive's row survives the purge; only then does the row mark it an archive.
    expect(removedWorktreeIdentity(store, 'r1::/ws/archived', 'local').isArchive).toBeUndefined()
    expect(
      record({
        kind: 'removed',
        worktreeId: 'r1::/ws/archived',
        path: '/ws/archived',
        ...removedWorktreeIdentity(store, 'r1::/ws/archived', 'local', { atPurge: true })
      })
    ).toBe(false)
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        {
          kind: 'removed',
          worktreeId: 'r1::/ws/archived',
          path: '/ws/archived',
          hostId: 'local',
          isArchive: true
        },
        NOW
      )
    ).toBe(false)
    expect(tombstones).toHaveLength(2)
    expect(tombstones[1]).toEqual({
      path: '/ws/moved-new',
      priorPaths: ['/ws/moved-old'],
      worktreeId: 'r1::/ws/moved-new',
      removedAt: REMOVED_AT
    })
  })

  it('caps at 500 and prunes entries older than 30 days on write', () => {
    let list: DeletedWorkspaceFolderTombstone[] = [
      {
        path: '/expired',
        worktreeId: 'r1::/expired',
        removedAt: NOW - DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS - 1
      }
    ]
    for (let i = 0; i < MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES + 10; i += 1) {
      list = appendDeletedWorkspaceFolderTombstone(
        list,
        { path: `/ws/${i}`, worktreeId: `r1::/ws/${i}`, removedAt: NOW - 1_000 + i },
        NOW
      )
    }
    expect(list).toHaveLength(MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
    expect(list.some((item) => item.worktreeId === 'r1::/expired')).toBe(false)
    expect(list[0]?.worktreeId).toBe('r1::/ws/10')
  })

  it('round-trips Windows UNC and extended paths through load normalization', () => {
    const saved = [
      { path: '\\\\server\\share\\gone', worktreeId: 'r1::unc', removedAt: REMOVED_AT },
      {
        path: '\\\\?\\C:\\work\\gone',
        priorPaths: ['C:\\work\\old', 'relative/old'],
        worktreeId: 'r1::ext',
        removedAt: REMOVED_AT
      },
      { path: 'relative/path', worktreeId: 'r1::rel', removedAt: REMOVED_AT },
      { path: '/no-time', worktreeId: 'r1::bad' }
    ]
    expect(normalizeDeletedWorkspaceFolderTombstones(JSON.parse(JSON.stringify(saved)))).toEqual([
      saved[0],
      { ...saved[1], priorPaths: ['C:\\work\\old'] }
    ])
    expect(normalizeDeletedWorkspaceFolderTombstones(undefined)).toBeUndefined()
  })
})
