import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  workspaceCreatedPayloadSchema,
  workspaceRemovedPayloadSchema
} from '../../../shared/plugins/events/plugin-events'
import {
  setPluginHookRunner,
  type PluginHookRunner
} from '../../plugins/hooks/plugin-hook-dispatch'
import {
  removedWorktreeLifecycleEvent,
  removedWorktreeLifecyclePath,
  repoWorktreeLifecycleKind
} from '../../runtime/workspaces/lifecycle/worktree-lifecycle-event'

const mocks = vi.hoisted(() => ({
  emitEvent: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.314',
    getPath: () => '/tmp',
    getAppPath: () => process.cwd(),
    isPackaged: false
  }
}))

vi.mock('../main-process-state', () => ({
  mainProcessState: {
    core: {
      pluginService: {
        emitEvent: mocks.emitEvent
      }
    }
  }
}))

import { emitPluginWorktreeLifecycle } from './main-process-pty-startup'

describe('emitPluginWorktreeLifecycle', () => {
  const hookRun = vi.fn<PluginHookRunner['run']>(async (_event, payload) => ({
    kind: 'continue',
    payload
  }))

  beforeEach(() => {
    mocks.emitEvent.mockReset()
    hookRun.mockReset()
    hookRun.mockImplementation(async (_event, payload) => ({ kind: 'continue', payload }))
    setPluginHookRunner({
      wants: (event) => event === 'workspace.create.after',
      run: hookRun
    })
  })

  afterEach(() => {
    setPluginHookRunner(null)
  })

  it('emits workspace.created, workspace.create.after, and workspace.removed for project-group folders', () => {
    emitPluginWorktreeLifecycle({
      kind: 'created',
      worktreeId: 'folder:fw-1',
      path: '/tmp/group-folder',
      branch: '',
      workspaceKind: 'folder'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [createdEvent, createdPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(createdEvent).toBe('workspace.created')
    expect(workspaceCreatedPayloadSchema.parse(createdPayload)).toEqual({
      workspaceId: 'folder:fw-1',
      workspaceListId: 'folder:fw-1',
      kind: 'folder',
      path: '/tmp/group-folder',
      branch: ''
    })
    expect(hookRun).toHaveBeenCalledWith('workspace.create.after', {
      workspaceId: 'folder:fw-1',
      kind: 'folder',
      path: '/tmp/group-folder',
      branch: ''
    })

    mocks.emitEvent.mockReset()
    hookRun.mockReset()

    emitPluginWorktreeLifecycle({
      kind: 'removed',
      worktreeId: 'folder:fw-1',
      path: '/tmp/group-folder',
      workspaceKind: 'folder'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [removedEvent, removedPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(removedEvent).toBe('workspace.removed')
    expect(workspaceRemovedPayloadSchema.parse(removedPayload)).toEqual({
      workspaceId: 'folder:fw-1',
      workspaceListId: 'folder:fw-1',
      kind: 'folder',
      path: '/tmp/group-folder'
    })
    expect(hookRun).not.toHaveBeenCalled()
  })

  it('emits kind: folder and empty branch for folder-project workspaces', () => {
    emitPluginWorktreeLifecycle({
      kind: 'created',
      worktreeId: 'repo-1::/tmp/proj#inst-1',
      path: '/tmp/proj',
      branch: 'refs/heads/main',
      identityKey: 'k-1',
      workspaceKind: 'folder'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [createdEvent, createdPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(createdEvent).toBe('workspace.created')
    expect(workspaceCreatedPayloadSchema.parse(createdPayload)).toEqual({
      workspaceId: 'repo-1::/tmp/proj#inst-1',
      workspaceListId: 'identity:k-1',
      kind: 'folder',
      path: '/tmp/proj',
      branch: ''
    })
    expect(hookRun).toHaveBeenCalledWith('workspace.create.after', {
      workspaceId: 'repo-1::/tmp/proj#inst-1',
      kind: 'folder',
      path: '/tmp/proj',
      branch: ''
    })

    mocks.emitEvent.mockReset()
    hookRun.mockReset()

    emitPluginWorktreeLifecycle({
      kind: 'removed',
      worktreeId: 'repo-1::/tmp/proj#inst-1',
      path: '/tmp/proj',
      identityKey: 'k-1',
      workspaceKind: 'folder'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [removedEvent, removedPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(removedEvent).toBe('workspace.removed')
    expect(workspaceRemovedPayloadSchema.parse(removedPayload)).toEqual({
      workspaceId: 'repo-1::/tmp/proj#inst-1',
      workspaceListId: 'identity:k-1',
      kind: 'folder',
      path: '/tmp/proj'
    })
    expect(hookRun).not.toHaveBeenCalled()
  })

  it('keeps kind: worktree and shortened branch for git worktrees', () => {
    emitPluginWorktreeLifecycle({
      kind: 'created',
      worktreeId: 'repo-1::/tmp/wt-1',
      path: '/tmp/wt-1',
      branch: 'refs/heads/feat/x',
      identityKey: 'k-2'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [createdEvent, createdPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(createdEvent).toBe('workspace.created')
    expect(workspaceCreatedPayloadSchema.parse(createdPayload)).toEqual({
      workspaceId: 'repo-1::/tmp/wt-1',
      workspaceListId: 'identity:k-2',
      kind: 'worktree',
      path: '/tmp/wt-1',
      branch: 'feat/x'
    })
    expect(hookRun).toHaveBeenCalledWith('workspace.create.after', {
      workspaceId: 'repo-1::/tmp/wt-1',
      kind: 'worktree',
      path: '/tmp/wt-1',
      branch: 'feat/x'
    })

    mocks.emitEvent.mockReset()
    hookRun.mockReset()

    emitPluginWorktreeLifecycle({
      kind: 'removed',
      worktreeId: 'repo-1::/tmp/wt-1',
      path: '/tmp/wt-1',
      identityKey: 'k-2'
    })

    expect(mocks.emitEvent).toHaveBeenCalledTimes(1)
    const [removedEvent, removedPayload] = mocks.emitEvent.mock.calls[0] ?? []
    expect(removedEvent).toBe('workspace.removed')
    expect(workspaceRemovedPayloadSchema.parse(removedPayload)).toEqual({
      workspaceId: 'repo-1::/tmp/wt-1',
      workspaceListId: 'identity:k-2',
      kind: 'worktree',
      path: '/tmp/wt-1'
    })
    expect(hookRun).not.toHaveBeenCalled()
  })
})

describe('worktree lifecycle folder kind helpers', () => {
  it('attaches workspaceKind: folder only for folder repos', () => {
    expect(repoWorktreeLifecycleKind({ kind: 'folder' })).toEqual({ workspaceKind: 'folder' })
    expect(repoWorktreeLifecycleKind({ kind: 'git' })).toEqual({})
    expect(repoWorktreeLifecycleKind(undefined)).toEqual({})

    expect(
      removedWorktreeLifecycleEvent(
        { id: 'repo-1::/tmp/proj#inst-1', path: '/tmp/proj' },
        { identityKey: 'k-1' },
        { kind: 'folder' }
      )
    ).toEqual({
      kind: 'removed',
      worktreeId: 'repo-1::/tmp/proj#inst-1',
      path: '/tmp/proj',
      identityKey: 'k-1',
      workspaceKind: 'folder'
    })

    const gitRemoved = removedWorktreeLifecycleEvent(
      { id: 'repo-1::/tmp/wt-1', path: '/tmp/wt-1' },
      { identityKey: 'k-2' },
      { kind: 'git' }
    )
    expect(gitRemoved).toEqual({
      kind: 'removed',
      worktreeId: 'repo-1::/tmp/wt-1',
      path: '/tmp/wt-1',
      identityKey: 'k-2'
    })
    expect('workspaceKind' in gitRemoved).toBe(false)

    const missingRepoRemoved = removedWorktreeLifecycleEvent(
      { id: 'repo-1::/tmp/wt-1', path: '/tmp/wt-1' },
      { identityKey: 'k-2' }
    )
    expect(missingRepoRemoved).toEqual({
      kind: 'removed',
      worktreeId: 'repo-1::/tmp/wt-1',
      path: '/tmp/wt-1',
      identityKey: 'k-2'
    })
    expect('workspaceKind' in missingRepoRemoved).toBe(false)
  })

  it('resolves removedWorktreeLifecyclePath for folder repos with or without taskFolderRoot and keeps worktreePath for git repos', () => {
    expect(
      removedWorktreeLifecyclePath(
        '/tmp/proj::workspace:uuid',
        { kind: 'folder', path: '/tmp/proj' },
        undefined
      )
    ).toBe('/tmp/proj')
    expect(
      removedWorktreeLifecyclePath(
        '/tmp/proj::workspace:uuid',
        { kind: 'folder', path: '/tmp/proj' },
        { taskFolderRoot: '/tmp/task-root' }
      )
    ).toBe('/tmp/task-root')
    expect(
      removedWorktreeLifecyclePath(
        '/tmp/wt-1',
        { kind: 'git', path: '/tmp/repo' },
        { taskFolderRoot: '/tmp/task-root' }
      )
    ).toBe('/tmp/wt-1')
    expect(removedWorktreeLifecyclePath('/tmp/wt-1', undefined, undefined)).toBe('/tmp/wt-1')
  })
})
