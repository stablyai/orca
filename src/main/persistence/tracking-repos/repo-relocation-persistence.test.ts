import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { MobileDiffReviewState } from '../../../shared/file-review/diff-comment-types'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  migrateLegacyWorktreeMetadata,
  peekWorktreeMetaForHost
} from '../loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../loading-store/worktree-metadata/worktree-meta-write-normalization'
import { applyRepoRelocationToState } from './repo-relocation-persistence'
import { rebaseIfInside } from './repo-relocation-session-paths'

it('keeps paths outside the moved folder, including traversal on Windows', () => {
  expect(rebaseIfInside('/old/app/../shared', '/old/app', '/new/app')).toBe('/old/app/../shared')
  expect(rebaseIfInside('C:\\old\\app\\..\\shared', 'C:\\old\\app', 'D:\\new')).toBe(
    'C:\\old\\app\\..\\shared'
  )
  expect(rebaseIfInside('/old/x/../app/lib', '/old/./app', '/new/./app')).toBe('/new/app/lib')
})

it('moves local sessions and automation targets once even when SSH owns the raw id', () => {
  const state = getDefaultPersistedState('/home/sample')
  const repo = { id: 'app', path: '/a', displayName: 'app', badgeColor: 'blue', addedAt: 1 }
  state.repos = [repo, { ...repo, connectionId: 'remote' }]
  const oldId = composeWorktreeId(repo.id, '/a')
  const newId = composeWorktreeId(repo.id, '/a/new')
  const remote = 'ssh:remote'
  state.worktreeMeta[oldId] = mergeWorktreeMetaForWrite(
    undefined,
    { displayName: 'Remote' },
    { instanceId: 'remote-instance', hostId: remote }
  )
  state.ui.notificationsMutedByWorktree = { [oldId]: true }
  state.ui.showDotfilesByWorktree = { [oldId]: true, [newId]: false }
  const original = {
    ...state.workspaceSession,
    activeWorktreeId: oldId,
    markdownFrontmatterVisible: { '/a/README.md': true }
  }
  state.workspaceSession = original
  state.workspaceSessionsByHostId = { local: original, [remote]: original }
  const automation: Automation = {
    id: 'local',
    name: 'Check',
    prompt: 'Check',
    agentId: 'claude',
    precheck: null,
    projectId: repo.id,
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: oldId,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 1,
    enabled: true,
    nextRunAt: 1,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 1,
    createdAt: 1,
    updatedAt: 1
  }
  const context = {
    kind: 'workspace-run' as const,
    projectId: 'project',
    repoId: repo.id,
    projectHostSetupId: 'setup',
    path: '/a'
  }
  state.automations = [
    { ...automation, runContext: { ...context, hostId: 'local' } },
    {
      ...automation,
      id: 'ssh',
      runContext: { ...context, hostId: remote },
      executionTargetType: 'ssh',
      executionTargetId: 'remote'
    },
    {
      ...automation,
      id: 'new',
      workspaceId: null,
      workspaceMode: 'new_per_run',
      runContext: { ...context, hostId: 'local' }
    }
  ]
  applyRepoRelocationToState(
    state,
    repo,
    '/a',
    '/a/new',
    new Map([
      [oldId, newId],
      [composeWorktreeId(repo.id, '/a/wt'), composeWorktreeId(repo.id, '/a/new/wt')]
    ])
  )
  expect(state.worktreeMeta[oldId]?.displayName).toBe('Remote')
  expect(state.ui.notificationsMutedByWorktree).toEqual({ [oldId]: true, [newId]: true })
  expect(state.ui.showDotfilesByWorktree).toEqual({ [oldId]: true, [newId]: false })
  expect(state.workspaceSession.activeWorktreeId).toBe(newId)
  expect(state.workspaceSession.markdownFrontmatterVisible).toEqual({ '/a/new/README.md': true })
  expect(state.workspaceSessionsByHostId.local?.activeWorktreeId).toBe(newId)
  expect(state.workspaceSessionsByHostId[remote]).toEqual(original)
  expect(state.automations).toMatchObject([
    { workspaceId: newId, runContext: { path: '/a/new' } },
    { workspaceId: oldId, runContext: { path: '/a' } },
    { workspaceId: null, runContext: { path: '/a/new' } }
  ])
})

it('merges tabs and open files already under a nested destination without rebasing them twice', () => {
  const state = getDefaultPersistedState('/home/sample')
  const repo = { id: 'app', path: '/a', displayName: 'app', badgeColor: 'blue', addedAt: 1 }
  state.repos = [repo]
  const oldId = composeWorktreeId('app', '/a')
  const newId = composeWorktreeId('app', '/a/new')
  const tab = (worktreeId: string, id: string, startupCwd: string) => ({
    id,
    worktreeId,
    title: id,
    ptyId: null,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    startupCwd
  })
  const file = (worktreeId: string, filePath: string) => ({
    worktreeId,
    filePath,
    relativePath: 'file',
    language: 'markdown'
  })
  state.workspaceSession = {
    ...state.workspaceSession,
    tabsByWorktree: {
      [oldId]: [tab(oldId, 'source', '/a/src')],
      [newId]: [tab(newId, 'target', '/a/new/docs')]
    },
    activeTabIdByWorktree: { [newId]: 'target' },
    openFilesByWorktree: {
      [oldId]: [file(oldId, '/a/file'), file(oldId, '/physical/shared')],
      [newId]: [file(newId, '/a/new/shared')]
    }
  }
  applyRepoRelocationToState(state, repo, '/a', '/a/new', new Map([[oldId, newId]]), {
    physicalRoot: '/physical'
  })
  expect(state.workspaceSession.tabsByWorktree).toEqual({
    [newId]: [tab(newId, 'target', '/a/new/docs'), tab(newId, 'source', '/a/new/src')]
  })
  expect(state.workspaceSession.activeTabIdByWorktree?.[newId]).toBe('target')
  expect(state.workspaceSession.openFilesByWorktree?.[newId]?.map((row) => row.filePath)).toEqual([
    '/a/new/shared',
    '/a/new/file'
  ])
})

it.each(['canonical', 'legacy', 'shared'])(
  'merges alias metadata and review notes without changing the destination identity (%s)',
  (storage) => {
    const state = getDefaultPersistedState('/home/sample')
    const repo = { id: 'app', path: '/alias', displayName: 'app', badgeColor: 'blue', addedAt: 1 }
    state.repos = [repo]
    const physical = composeWorktreeId('app', '/old')
    const alias = composeWorktreeId('app', '/alias')
    const target = composeWorktreeId('app', '/new')
    const note = (worktreeId: string, id: string, body: string, updatedAt: number) => ({
      worktreeId,
      id,
      body,
      filePath: 'README.md',
      lineNumber: 1,
      side: 'modified' as const,
      createdAt: 1,
      updatedAt
    })
    const mobileReview: MobileDiffReviewState = {
      version: 1,
      updatedAt: 12,
      files: { readme: { key: 'readme', filePath: 'README.md', scope: 'branch', reviewedAt: 11 } }
    }
    const owner = { installationId: 'install', botId: 'alias-bot', how: 'created' as const }
    const existingOwner = { ...owner, botId: 'physical-bot', released: true as const }
    for (const id of [physical, alias]) {
      const main = id === physical
      state.worktreeMeta[id] = mergeWorktreeMetaForWrite(
        undefined,
        {
          ...(main
            ? {
                ...(storage === 'shared' ? { botOwner: existingOwner } : {}),
                preserveBranchOnDelete: false,
                manualOrder: 0
              }
            : {
                botOwner: owner,
                mobileDiffReview: mobileReview,
                baseRef: 'origin/main',
                preserveBranchOnDelete: true,
                manualOrder: 1,
                projectHostSetupId: 'stale-setup'
              }),
          displayName: main ? 'Main' : '',
          comment: main ? '' : 'Alias notes',
          isPinned: !main,
          priorWorktreeIds: [main ? 'previous-main' : 'previous-alias'],
          diffComments: [
            note(id, main ? 'a' : 'b', main ? 'first' : 'second', 1),
            note(id, 'shared', main ? 'draft' : 'edited', main ? 1 : 2)
          ]
        },
        { hostId: 'local', instanceId: main ? 'main' : 'link' }
      )
      if (storage !== 'legacy') {
        migrateLegacyWorktreeMetadata(state, id, 'local')
      }
    }
    const remote = mergeWorktreeMetaForWrite(
      undefined,
      { comment: 'Remote only' },
      { hostId: 'ssh:other', instanceId: 'other' }
    )
    if (storage === 'shared') {
      state.worktreeMeta[alias] = remote
    }
    const moves = new Map([
      [physical, target],
      [alias, target]
    ])
    applyRepoRelocationToState(state, repo, '/alias', '/new', moves, { physicalRoot: '/old' })
    const row = peekWorktreeMetaForHost({ state }, target, 'local')
    expect(row?.diffComments).toEqual([
      note(target, 'a', 'first', 1),
      note(target, 'shared', 'edited', 2),
      note(target, 'b', 'second', 1)
    ])
    expect(row).toMatchObject({
      instanceId: 'main',
      displayName: 'Main',
      comment: 'Alias notes',
      isPinned: true
    })
    expect(row?.botOwner).toEqual(storage === 'shared' ? existingOwner : owner)
    expect(row?.mobileDiffReview).toEqual(mobileReview)
    expect(row).toMatchObject({
      baseRef: 'origin/main',
      preserveBranchOnDelete: false,
      manualOrder: 0,
      hostId: 'local'
    })
    expect(row?.projectHostSetupId).toBeUndefined()
    expect(row?.priorWorktreeIds?.toSorted()).toEqual(
      [physical, alias, 'previous-main', 'previous-alias'].sort()
    )
    expect(state.worktreeMeta[target]).toBe(row)
    if (storage === 'shared') {
      expect(peekWorktreeMetaForHost({ state }, alias, 'ssh:other')).toBe(remote)
    }
    for (const id of [physical, alias]) {
      expect(peekWorktreeMetaForHost({ state }, id, 'local')).toBeUndefined()
    }
  }
)
