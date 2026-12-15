import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { paletteFilterForResolvedSelection, resolvePaletteFilterSelection } from './palette-filter'
import { worktreeJumpPaletteOpeningFilter } from './palette-opening-filter'

const HOME = 'folder:bot-home'

function bot(hostId: ExecutionHostId): Bot {
  return stampBotHost(hostId, {
    id: 'bot',
    name: 'Demo bot',
    folder: 'bot-home',
    folderWorkspaceId: 'bot-home',
    hostId: 'local',
    chatSessionId: null,
    agent: 'codex',
    avatar: '',
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 0,
    updatedAt: 0
  })
}

it('starts with the proven view owner only when that machine has a selectable filter', () => {
  const remote = bot('runtime:remote')
  const local = bot('local')
  const shared = bot('runtime:shared')
  const options: { id: ExecutionHostId }[] = [
    { id: 'local' },
    { id: 'runtime:other' },
    { id: 'runtime:remote' }
  ]
  const state: AppState = {
    ...useAppStore.getInitialState(),
    activeView: 'terminal',
    activeWorkspaceKey: HOME,
    activeWorktreeId: HOME,
    activeWorkspaceExecutionHostId: remote.hostId,
    visibleWorkspaceHostIds: ['local', 'runtime:other'],
    filterRepoIds: ['project']
  }
  const filter = (overrides: Partial<AppState>, bots: readonly Bot[], hosts = options) =>
    paletteFilterForResolvedSelection(
      resolvePaletteFilterSelection(
        worktreeJumpPaletteOpeningFilter({ ...state, ...overrides }, false, bots, []),
        hosts,
        hosts
      )
    )

  expect(filter({}, [local, remote])).toEqual({ hostIds: ['runtime:remote'], repoIds: [] })
  expect(filter({ activeWorkspaceExecutionHostId: local.hostId }, [local], [options[0]])).toEqual({
    hostIds: [],
    repoIds: []
  })
  expect(filter({ activeWorkspaceExecutionHostId: shared.hostId }, [shared])).toEqual({
    hostIds: [],
    repoIds: []
  })
  const sidebar = { hostIds: ['local', 'runtime:other'], repoIds: ['project'] }
  expect(
    filter({ activeWorkspaceKey: worktreeWorkspaceKey('repo::/project') }, [local, remote])
  ).toEqual(sidebar)
  expect(filter({ activeView: 'tasks' }, [local, remote])).toEqual(sidebar)
  expect(filter({ activeView: 'skills' }, [local, remote])).toEqual(sidebar)
  const teammateKey = personWorkspaceKey({
    folderWorkspaceId: 'bot-home',
    botId: 'bot',
    accountId: 'teammate'
  })
  expect(filter({ activeWorkspaceKey: teammateKey }, [remote])).toEqual(sidebar)
  expect(filter({}, [])).toEqual(sidebar)
  expect(filter({ activeWorkspaceExecutionHostId: null }, [local, remote])).toEqual(sidebar)
  expect(filter({ activeWorkspaceExecutionHostId: null }, [remote])).toEqual(sidebar)
  const wsl = bot('runtime:wsl:Ubuntu')
  expect(
    filter(
      { activeWorkspaceExecutionHostId: wsl.hostId },
      [wsl],
      [{ id: 'local' }, { id: 'runtime:wsl%3AUbuntu' }]
    )
  ).toEqual({ hostIds: ['runtime:wsl%3AUbuntu'], repoIds: [] })
})
