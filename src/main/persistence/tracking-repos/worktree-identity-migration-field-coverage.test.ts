import { describe, expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

import { migrateWorktreeIdentity } from './worktree-identity-migration'

const REPO = 'repo'
const OLD = `${REPO}::/old/path`
const NEW = `${REPO}::/new/path`

type SessionField = keyof WorkspaceSessionState

const REFERENCE_FIXTURES: Partial<Record<SessionField, Partial<WorkspaceSessionState>>> = {
  clientHostedBrowserPagesByWorktree: {
    clientHostedBrowserPagesByWorktree: {
      [OLD]: [
        {
          v: 1,
          browserPageId: 'chp',
          workspaceId: OLD,
          browserProfileId: 'profile',
          url: 'https://e.com',
          title: 'E',
          pairedDeviceId: 'device',
          savedAt: 1
        }
      ]
    }
  },
  closedTerminalTabTombstonesByTabId: {
    closedTerminalTabTombstonesByTabId: { 'tab-1': { closedAt: 5, worktreeId: OLD } }
  }
}

function persistedState(session: WorkspaceSessionState): PersistedState {
  return { ...getDefaultPersistedState('/home/test'), workspaceSession: session }
}

describe('migrateWorktreeIdentity worktree-reference coverage', () => {
  it('preserves unsaved files when Windows startup merges two spellings of a checkout', () => {
    const oldId = 'repo::C:\\work\\app'
    const newId = 'repo::C:/work/app'
    const file = (worktreeId: string, name: string) => ({
      worktreeId,
      filePath: `C:/work/app/${name}`,
      relativePath: name,
      language: 'typescript'
    })
    const state = persistedState({
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [newId]: [
          { ...file(newId, 'main.ts'), dirtyDraftContent: '' },
          file(newId, 'main.ts'),
          file(newId, 'shared.ts')
        ],
        [oldId]: [
          { ...file(oldId, 'shared.ts'), dirtyDraftContent: 'edited' },
          { ...file(oldId, 'notes.ts'), dirtyDraftContent: 'unsaved' }
        ]
      }
    })

    migrateWorktreeIdentity(state, oldId, newId, true)
    expect(state.workspaceSession.openFilesByWorktree).toEqual({
      [newId]: [
        { ...file(newId, 'main.ts'), dirtyDraftContent: '' },
        { ...file(newId, 'shared.ts'), dirtyDraftContent: 'edited' },
        { ...file(newId, 'notes.ts'), dirtyDraftContent: 'unsaved' }
      ]
    })
  })

  it('renames a markdown preview’s owner wherever it is shown', () => {
    const other = `${REPO}::/other`
    const id = (path: string) =>
      `markdown-preview::editor:${encodeURIComponent(`${REPO}::${path}`)}:local:%2Fn.md`
    const tab = (worktreeId: string, entityId: string) => ({
      id: entityId,
      entityId,
      groupId: 'g',
      worktreeId,
      contentType: 'editor' as const,
      label: '',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const state = persistedState({
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        [OLD]: [tab(OLD, id('/old/path')), tab(OLD, id('/other'))],
        [other]: [tab(other, id('/old/path'))]
      },
      activeFileIdByWorktree: { [OLD]: id('/old/path') }
    })

    migrateWorktreeIdentity(state, OLD, NEW)
    const { unifiedTabs, activeFileIdByWorktree } = state.workspaceSession
    expect(unifiedTabs?.[NEW]?.map((entry) => entry.entityId)).toEqual([
      id('/new/path'),
      id('/other')
    ])
    expect(unifiedTabs?.[other]?.map((entry) => entry.entityId)).toEqual([id('/new/path')])
    expect(activeFileIdByWorktree).toEqual({ [NEW]: id('/new/path') })
  })

  it('keeps client-hosted browser pages from both spellings when startup merges them', () => {
    const oldId = 'repo::C:\\work\\app'
    const newId = 'repo::C:/work/app'
    const page = (workspaceId: string, browserPageId: string) => ({
      v: 1 as const,
      browserPageId,
      workspaceId,
      browserProfileId: 'default',
      url: 'https://example.com',
      title: 'Example',
      pairedDeviceId: 'device-1',
      savedAt: 1
    })
    const state = persistedState({
      ...getDefaultWorkspaceSession(),
      clientHostedBrowserPagesByWorktree: {
        [newId]: [page(newId, 'p1')],
        [oldId]: [page(oldId, 'p1'), page(oldId, 'p2')]
      }
    })

    migrateWorktreeIdentity(state, oldId, newId, true)
    expect(state.workspaceSession.clientHostedBrowserPagesByWorktree).toEqual({
      [newId]: [page(newId, 'p1'), page(newId, 'p2')]
    })
  })

  // Collector checks keys only; rehydration also requires each row's workspaceId to match.
  it('re-points the workspaceId inside each client-hosted browser page row', () => {
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      ...REFERENCE_FIXTURES.clientHostedBrowserPagesByWorktree
    }
    const state = persistedState(session)
    migrateWorktreeIdentity(state, OLD, NEW)
    expect(state.workspaceSession.clientHostedBrowserPagesByWorktree?.[NEW]?.[0]?.workspaceId).toBe(
      NEW
    )
  })

  it('migrates host partitions, not just the local blob', () => {
    const hostSession: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      ...REFERENCE_FIXTURES.closedTerminalTabTombstonesByTabId
    }
    const state = persistedState(getDefaultWorkspaceSession())
    state.workspaceSessionsByHostId = { 'ssh:target': hostSession }
    expect(migrateWorktreeIdentity(state, OLD, NEW)).toBe(true)
    expect(
      state.workspaceSessionsByHostId?.['ssh:target']?.closedTerminalTabTombstonesByTabId?.['tab-1']
        ?.worktreeId
    ).toBe(NEW)
  })

  it('re-keys a cross-store link by its child and never touches a parent in another store', () => {
    // A copied profile can name the same locator in the other store.
    const parent = {
      installationId: 'other-install',
      workspaceKey: 'worktree:repo::/old/path',
      instanceId: 'parent-instance'
    }
    const state = persistedState(getDefaultWorkspaceSession())
    state.crossStoreLineageByChildKey = {
      'worktree:repo::/old/path': { childWorkspaceKey: 'worktree:repo::/old/path', parent },
      'worktree:repo::/sibling': { childWorkspaceKey: 'worktree:repo::/sibling', parent }
    }

    expect(migrateWorktreeIdentity(state, OLD, NEW)).toBe(true)
    expect(state.crossStoreLineageByChildKey).toEqual({
      'worktree:repo::/new/path': {
        childWorkspaceKey: 'worktree:repo::/new/path',
        parent: {
          installationId: 'other-install',
          workspaceKey: 'worktree:repo::/old/path',
          instanceId: 'parent-instance'
        }
      },
      'worktree:repo::/sibling': {
        childWorkspaceKey: 'worktree:repo::/sibling',
        parent: {
          installationId: 'other-install',
          workspaceKey: 'worktree:repo::/old/path',
          instanceId: 'parent-instance'
        }
      }
    })
  })
})
