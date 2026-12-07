import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { shouldMuteHiddenProjectNotification } from './hidden-project-notification-mute'

it('applies the receiving client’s project filter and keeps identically named host copies distinct', () => {
  const repo: Repo = { id: 'app', displayName: 'App', path: '/app', badgeColor: '', addedAt: 0 }
  const settings = getDefaultSettings('/home/fixture')
  settings.notifications.muteHiddenProjects = true
  const state = {
    settings,
    persistedUIReady: true,
    repos: [
      { ...repo, executionHostId: 'runtime:alpha', connectionId: 'target', hiddenAt: 1 },
      { ...repo, executionHostId: 'runtime:alpha', connectionId: 'other' },
      { ...repo, executionHostId: 'runtime:beta' },
      { ...repo, id: 'docs', executionHostId: 'runtime:beta' }
    ] satisfies Repo[],
    filterRepoIds: ['app'],
    worktreesByRepo: {
      app: [
        {
          id: 'app::/app',
          repoId: 'app',
          hostId: 'ssh:target',
          runtimeOwnerEnvironmentId: 'alpha'
        },
        {
          id: 'app::/app',
          repoId: 'app',
          hostId: 'ssh:other',
          runtimeOwnerEnvironmentId: 'alpha'
        },
        { id: 'app::/app', repoId: 'app', hostId: 'runtime:beta' }
      ]
    } satisfies Parameters<typeof shouldMuteHiddenProjectNotification>[0]['worktreesByRepo']
  }
  const notification = { worktreeId: 'worktree:app::/app' }
  const fromAlpha = { ...notification, executionHost: 'runtime:alpha' } as const
  const fromBeta = { ...notification, executionHost: 'runtime:beta' } as const

  expect(
    shouldMuteHiddenProjectNotification(state, {
      ...fromAlpha,
      workspaceExecutionHostId: 'ssh:target'
    })
  ).toBe(true)
  expect(
    shouldMuteHiddenProjectNotification(state, {
      ...fromAlpha,
      workspaceExecutionHostId: 'ssh:other'
    })
  ).toBe(false)
  expect(shouldMuteHiddenProjectNotification(state, fromBeta)).toBe(false)
  expect(shouldMuteHiddenProjectNotification({ ...state, filterRepoIds: ['docs'] }, fromBeta)).toBe(
    true
  )
  expect(shouldMuteHiddenProjectNotification(state, notification)).toBe(false)
})
