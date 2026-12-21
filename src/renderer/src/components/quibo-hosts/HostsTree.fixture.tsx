import { defineFixture } from '../../component-fixtures/component-fixture'
import { HostsTree } from './HostsTree'
import type { HostEntry } from './hosts-model'

const HOSTS: HostEntry[] = [
  {
    id: 'local',
    name: 'Local',
    connection: 'local',
    online: true,
    owner: 'self',
    orgs: [
      {
        id: 'quibo',
        name: 'Quibo',
        agents: [
          { id: 'q1', name: 'worker-1', state: 'working' },
          { id: 'q2', name: 'reviewer', state: 'idle' }
        ]
      }
    ]
  },
  {
    id: 'mini',
    name: 'Mac mini',
    connection: 'tailscale',
    online: true,
    owner: 'self',
    orgs: [
      {
        id: 'lh',
        name: 'Learning Heroes',
        agents: [
          { id: 'a1', name: 'orchestrator', state: 'working' },
          { id: 'a2', name: 'architect', state: 'idle' },
          { id: 'a3', name: 'listener', state: 'working' },
          { id: 'a4', name: 'tickets', state: 'blocked' },
          { id: 'a5', name: 'workers', state: 'working' }
        ]
      },
      {
        id: 'quibo',
        name: 'Quibo',
        agents: [{ id: 'm1', name: 'worker-2', state: 'working' }]
      }
    ]
  },
  {
    id: 'rafael',
    name: "Rafael's Mac mini",
    connection: 'tailscale',
    online: true,
    owner: 'other',
    orgs: [{ id: 'x', name: 'Hidden', agents: [] }]
  }
]

export const hosts = defineFixture({
  width: 240,
  render: () => (
    <div className="flex h-[420px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
      <HostsTree hosts={HOSTS} />
    </div>
  )
})
