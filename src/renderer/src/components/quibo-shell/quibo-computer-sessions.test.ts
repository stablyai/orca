import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { collectComputerSessions } from './quibo-computer-sessions'
import type { QuiboComputerOption } from './quibo-shell-types'

const repo = (id: string, host: Partial<Repo>): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 0,
  ...host
})
const computer = (overrides: Partial<QuiboComputerOption>): QuiboComputerOption => ({
  id: 'local',
  label: 'Studio',
  subtitle: '',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null,
  ...overrides
})

describe('collectComputerSessions', () => {
  it('lists each terminal once, under the computer it is reached through', () => {
    const on = (overrides: Partial<QuiboComputerOption>) =>
      collectComputerSessions(computer(overrides), {
        repos: [
          repo('shop', {}),
          repo('server', { connectionId: 'box' }),
          repo('billing', { executionHostId: 'runtime:mini' })
        ],
        worktreesByRepo: {},
        detectedWorktreesByRepo: {},
        folderWorkspaces: [],
        projectGroups: [],
        isBotHome: () => false,
        liveWorkspaceIds: new Set(['shop::/w/a', 'server::/w/b', 'billing::/w/c'])
      }).map(({ id, hostId, computerId }) => [id, hostId, computerId])

    const here = [
      ['shop::/w/a', 'local', 'local'],
      ['server::/w/b', 'ssh:box', 'local']
    ]
    const mini = [['billing::/w/c', 'runtime:mini', 'mini']]
    expect(on({})).toEqual(here)
    expect(
      on({ id: 'mini', isLocal: false, target: { kind: 'environment', environmentId: 'mini' } })
    ).toEqual(mini)
    expect(on({ id: 'all', isAllMachines: true })).toEqual([...here, ...mini])
  })
})
