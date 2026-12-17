// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { repo, worktree } from '../grouping/worktree-list-groups-test-fixtures'
import { getVisibleWorktreeShortcutTargets } from './visible-worktrees'

afterEach(() => {
  setBotHostListing({ hosts: [], updateNeeded: [] })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('pending shortcuts skip other devices and bot workers, retaining top-level bot workspaces', () => {
  const bot = makeTestBot()
  const owner = { botId: bot.id, installationId: 'local-store', how: 'created' } as const
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([bot])
  useAppStore.setState({
    repos: [repo],
    projectGroups: [makeProjectGroup()],
    groupBy: 'repo',
    showSleepingWorkspaces: true,
    hideWorkspacesFromOtherDevices: true,
    hideBotCreatedWorkspaces: true,
    folderWorkspaces: [
      makeFolderWorkspace({ id: bot.folderWorkspaceId, projectGroupId: 'bots' }),
      makeFolderWorkspace({ id: 'mine' }),
      makeFolderWorkspace({
        id: 'other',
        creatorProvenance: { kind: 'paired-device', deviceId: 'other' }
      }),
      makeFolderWorkspace({ id: 'worker', botOwner: owner })
    ],
    worktreesByRepo: {
      [repo.id]: [
        { ...worktree, hostId: 'local', id: 'worker', botOwner: owner },
        { ...worktree, hostId: 'local', id: 'top', botOwner: { ...owner, placement: 'top-level' } }
      ]
    }
  })
  const targets = () =>
    getVisibleWorktreeShortcutTargets()
      .map(({ id }) => id)
      .sort()
  expect(targets()).toEqual(['folder:mine', 'top'])
  useAppStore.setState({ hideWorkspacesFromOtherDevices: false, hideBotCreatedWorkspaces: false })
  expect(targets()).toEqual(['folder:mine', 'folder:other', 'folder:worker', 'top', 'worker'])
})
