import { describe, expect, it } from 'vitest'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineage,
  WorktreeLineage
} from '../../shared/worktree/lineage-types'
import {
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { readHostBotWorkspacePlace, type BotWorkspacePlaceStore } from './bot-workspace-place'

function makeStore(overrides: Partial<BotWorkspacePlaceStore> = {}): BotWorkspacePlaceStore {
  const metas: Record<string, { instanceId: string }> = {
    worker: { instanceId: 'worker#1' },
    helper: { instanceId: 'helper#1' },
    'group-worker': { instanceId: 'group-worker#1' },
    'remote-bot-worker': { instanceId: 'remote-bot-worker#1' },
    'remote-bot-helper': { instanceId: 'remote-bot-helper#1' },
    'remote-handed': { instanceId: 'remote-handed#1' },
    'remote-human': { instanceId: 'remote-human#1' }
  }
  const worktreeLineage: Record<string, WorktreeLineage> = {
    helper: {
      worktreeId: 'helper',
      worktreeInstanceId: 'helper#1',
      parentWorktreeId: 'worker',
      parentWorktreeInstanceId: 'worker#1',
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    },
    'remote-bot-helper': {
      worktreeId: 'remote-bot-helper',
      worktreeInstanceId: 'remote-bot-helper#1',
      parentWorktreeId: 'remote-bot-worker',
      parentWorktreeInstanceId: 'remote-bot-worker#1',
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    }
  }
  const workspaceLineage: Record<WorkspaceKey, WorkspaceLineage> = {
    'worktree:worker': {
      childWorkspaceKey: worktreeWorkspaceKey('worker'),
      childInstanceId: 'worker#1',
      parentWorkspaceKey: 'folder:bot-home',
      parentInstanceId: 'bot-home',
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    },
    'worktree:group-worker': {
      childWorkspaceKey: worktreeWorkspaceKey('group-worker'),
      childInstanceId: 'group-worker#1',
      parentWorkspaceKey: 'folder:group-home',
      parentInstanceId: 'group-home',
      origin: 'manual',
      capture: { source: 'bot-hand-over', confidence: 'explicit' },
      createdAt: 1
    },
    'folder:child-folder': {
      childWorkspaceKey: 'folder:child-folder',
      childInstanceId: 'child-folder',
      parentWorkspaceKey: 'folder:bot-home',
      parentInstanceId: 'bot-home',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
  }
  const crossStoreLineage: Record<WorkspaceKey, CrossStoreWorkspaceLineage> = {
    'worktree:remote-bot-worker': {
      childWorkspaceKey: worktreeWorkspaceKey('remote-bot-worker'),
      childInstanceId: 'remote-bot-worker#1',
      parent: {
        installationId: 'desktop-a',
        workspaceKey: 'folder:bot-home',
        instanceId: 'bot-home',
        botOwned: true
      },
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'inferred' },
      createdAt: 1
    },
    'worktree:remote-handed': {
      childWorkspaceKey: worktreeWorkspaceKey('remote-handed'),
      childInstanceId: 'remote-handed#1',
      parent: {
        installationId: 'desktop-a',
        workspaceKey: 'folder:bot-home',
        instanceId: 'bot-home'
      },
      origin: 'manual',
      capture: { source: 'bot-hand-over', confidence: 'explicit' },
      createdAt: 1
    },
    'worktree:remote-human': {
      childWorkspaceKey: worktreeWorkspaceKey('remote-human'),
      childInstanceId: 'remote-human#1',
      parent: {
        installationId: 'desktop-a',
        workspaceKey: 'folder:user-folder',
        instanceId: 'user-folder'
      },
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'inferred' },
      createdAt: 1
    }
  }
  const folders: Record<string, { id: string; isArchived: boolean }> = {
    'bot-home': { id: 'bot-home', isArchived: false },
    'group-home': { id: 'group-home', isArchived: false },
    'child-folder': { id: 'child-folder', isArchived: false }
  }
  return {
    getBots: () => [{ folderWorkspaceId: 'bot-home' }],
    getFolderWorkspace: (id) => folders[id],
    getWorktreeMeta: (id) => metas[id],
    getWorktreeLineage: (id) => worktreeLineage[id],
    getWorkspaceLineage: (key) => workspaceLineage[key],
    getCrossStoreWorkspaceLineage: (key) => crossStoreLineage[key],
    ...overrides
  }
}

describe('readHostBotWorkspacePlace', () => {
  it('classifies local bot/group homes, nested workspaces, child folders, and paired bot-owned workspaces', () => {
    const store = makeStore()
    expect(readHostBotWorkspacePlace(store, 'folder:bot-home')).toBe('home')
    expect(readHostBotWorkspacePlace(store, 'worker')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'helper')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'folder:child-folder')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'group-worker', 'local', () => ['group-home'])).toBe(
      'below-home'
    )
    expect(readHostBotWorkspacePlace(store, 'remote-bot-worker')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'remote-bot-helper')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'remote-handed')).toBe('below-home')
    expect(readHostBotWorkspacePlace(store, 'remote-human')).toBe(null)
    expect(readHostBotWorkspacePlace(store, 'unknown')).toBe(null)
  })

  it('works on a headless paired server with zero local bots and respects botsEnabled=false', () => {
    const headlessStore = makeStore({ getBots: () => [] })
    expect(readHostBotWorkspacePlace(headlessStore, 'remote-bot-worker')).toBe('below-home')
    expect(readHostBotWorkspacePlace(headlessStore, 'remote-bot-helper')).toBe('below-home')
    expect(readHostBotWorkspacePlace(headlessStore, 'remote-handed')).toBe('below-home')
    expect(readHostBotWorkspacePlace(headlessStore, 'remote-human')).toBe(null)

    const disabledStore = makeStore({ getSettings: () => ({ botsEnabled: false }) })
    expect(readHostBotWorkspacePlace(disabledStore, 'worker')).toBe(null)
    expect(readHostBotWorkspacePlace(disabledStore, 'remote-bot-worker')).toBe(null)
  })

  it('fails open on foreign host twin, archived home, or lineage cycle without mutating metadata', () => {
    const foreignHostStore = makeStore({
      peekWorktreeMetaForHost: (_id, hostId) =>
        hostId === 'local' ? { instanceId: 'worker#1' } : undefined
    })
    expect(readHostBotWorkspacePlace(foreignHostStore, 'worker', 'local')).toBe('below-home')
    expect(readHostBotWorkspacePlace(foreignHostStore, 'worker', 'ssh:other')).toBe(null)

    const archivedHomeStore = makeStore({
      getFolderWorkspace: (id) =>
        id === 'bot-home' ? { id: 'bot-home', isArchived: true } : undefined
    })
    expect(readHostBotWorkspacePlace(archivedHomeStore, 'worker')).toBe(null)

    const cyclicStore = makeStore({
      getWorktreeMeta: (id) => ({ instanceId: `${id}#1` }),
      getWorktreeLineage: (id) =>
        id === 'a'
          ? {
              worktreeId: 'a',
              worktreeInstanceId: 'a#1',
              parentWorktreeId: 'b',
              parentWorktreeInstanceId: 'b#1',
              origin: 'manual',
              capture: { source: 'manual-action', confidence: 'explicit' },
              createdAt: 1
            }
          : id === 'b'
            ? {
                worktreeId: 'b',
                worktreeInstanceId: 'b#1',
                parentWorktreeId: 'a',
                parentWorktreeInstanceId: 'a#1',
                origin: 'manual',
                capture: { source: 'manual-action', confidence: 'explicit' },
                createdAt: 1
              }
            : undefined
    })
    expect(readHostBotWorkspacePlace(cyclicStore, 'a')).toBe(null)
  })
})
