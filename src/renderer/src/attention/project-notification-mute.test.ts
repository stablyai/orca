import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  normalizeMutedNotificationProjectKeys,
  toNotificationProjectKey
} from '../../../shared/notifications/notification-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { resolveMutedNotificationProjectKey } from './project-notification-mute'

it('resolves host-qualified project keys and fails open when ambiguous or empty', () => {
  const base: Repo = { id: 'app', displayName: 'App', path: '/app', badgeColor: '', addedAt: 0 }
  const target: Repo = { ...base, executionHostId: 'runtime:alpha', connectionId: 'target' }
  const settings = getDefaultSettings('/home/fixture')
  settings.notifications.mutedNotificationProjectKeys = [toNotificationProjectKey(target)]

  const repos: Repo[] = [
    base,
    target,
    { ...base, executionHostId: 'runtime:alpha', connectionId: 'other' },
    { ...base, executionHostId: 'runtime:beta' },
    { ...base, id: 'docs', kind: 'folder', executionHostId: 'runtime:beta' }
  ]
  const state = {
    settings,
    repos,
    worktreesByRepo: {
      app: [
        { id: 'app::/app', repoId: 'app', hostId: 'local' as const },
        {
          id: 'app::/app',
          repoId: 'app',
          hostId: 'ssh:target' as const,
          runtimeOwnerEnvironmentId: 'alpha'
        },
        {
          id: 'app::/app',
          repoId: 'app',
          hostId: 'ssh:other' as const,
          runtimeOwnerEnvironmentId: 'alpha'
        },
        {
          id: 'app::/only',
          repoId: 'app',
          hostId: 'ssh:target' as const,
          runtimeOwnerEnvironmentId: 'alpha'
        },
        { id: 'app::/app', repoId: 'app', hostId: 'runtime:beta' as const }
      ]
    }
  }
  const cases: [Parameters<typeof resolveMutedNotificationProjectKey>[1], string | undefined][] = [
    [
      {
        worktreeId: 'worktree:app::/app',
        executionHost: 'runtime:alpha',
        workspaceExecutionHostId: 'ssh:target'
      },
      'runtime:alpha\0ssh:target\0app'
    ],
    [
      {
        worktreeId: 'worktree:app::/app',
        executionHost: 'runtime:alpha',
        workspaceExecutionHostId: 'ssh:other'
      },
      'runtime:alpha\0ssh:other\0app'
    ],
    [
      {
        worktreeId: 'worktree:app::/only',
        executionHost: 'runtime:alpha',
        workspaceExecutionHostId: null
      },
      'runtime:alpha\0ssh:target\0app'
    ],
    [
      {
        worktreeId: 'worktree:app::/app',
        executionHost: 'runtime:alpha',
        workspaceExecutionHostId: null
      },
      undefined
    ],
    [{ worktreeId: 'worktree:app::/app', executionHost: 'runtime:beta' }, 'runtime:beta\0app'],
    [{ worktreeId: 'worktree:app::/app', workspaceExecutionHostId: 'local' }, 'local\0app'],
    [{ worktreeId: 'worktree:app::/app' }, undefined],
    [{ worktreeId: 'folder:docs', executionHost: 'runtime:beta' }, 'runtime:beta\0docs'],
    [{ worktreeId: 'folder:bot-home', executionHost: 'runtime:beta' }, undefined]
  ]
  for (const [req, expected] of cases) {
    expect(resolveMutedNotificationProjectKey(state, req)).toBe(expected)
  }
  expect(
    resolveMutedNotificationProjectKey(
      { ...state, settings: getDefaultSettings('/home/fixture') },
      { worktreeId: 'worktree:app::/app', workspaceExecutionHostId: 'local' }
    )
  ).toBeUndefined()
  expect(
    normalizeMutedNotificationProjectKeys([
      'local\0app',
      'local\0app',
      'runtime:wsl:ubuntu\0r1',
      'runtime:wsl%3Aubuntu\0r1',
      'runtime:alpha\0ssh:box\0app',
      'local\0ssh:box\0app',
      'bad\0app',
      'local\0',
      42
    ])
  ).toEqual(['local\0app', 'runtime:wsl%3Aubuntu\0r1', 'runtime:alpha\0ssh:box\0app'])
})
