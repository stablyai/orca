import { describe, expect, it } from 'vitest'
import type { MergedExecutionHost } from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  resolveVisibleWorkspaceHostIds,
  workspaceHostScopeForVisibleHosts
} from '../../../../../../shared/workspace-view/workspace-host-visibility'
import { sidebarHostSwitchValue, visibleHostIdsForSwitchChoice } from './sidebar-host-switch'

const hosts: MergedExecutionHost[] = [
  { id: 'local' },
  { id: 'ssh:box', aliasHostIds: ['runtime:box-server'] },
  { id: 'runtime:box-server', mergedIntoHostId: 'ssh:box' }
]

describe('sidebar host switch', () => {
  it('restores every choice from the host filter it saves, merged rows included', () => {
    for (const choice of ['local', 'ssh:box', 'all'] as const) {
      const saved = visibleHostIdsForSwitchChoice(hosts, choice)
      const hydrated = resolveVisibleWorkspaceHostIds(
        saved,
        workspaceHostScopeForVisibleHosts(saved, 'all')
      )
      expect(sidebarHostSwitchValue(hosts, hydrated)).toBe(choice)
    }
    expect(visibleHostIdsForSwitchChoice(hosts, 'ssh:box')).toEqual([
      'ssh:box',
      'runtime:box-server'
    ])
    expect(sidebarHostSwitchValue(hosts, ['local', 'runtime:box-server'])).toBe('all')
  })
})
