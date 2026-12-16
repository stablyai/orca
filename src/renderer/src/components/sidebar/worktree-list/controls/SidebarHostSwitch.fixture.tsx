import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { SidebarHostSwitch } from './SidebarHostSwitch'

function environment(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id
  }
}

function Frame() {
  return (
    <div className="bg-worktree-sidebar pt-1.5">
      <SidebarHostSwitch />
    </div>
  )
}

export const allHosts = defineFixture({
  width: 280,
  store: { runtimeEnvironments: [environment('studio', 'Studio server')] },
  render: () => <Frame />
})

export const serverOnly = defineFixture({
  width: 280,
  store: {
    runtimeEnvironments: [environment('studio', 'Studio server')],
    visibleWorkspaceHostIds: ['runtime:studio']
  },
  render: () => <Frame />
})

export const threeHostsNarrow = defineFixture({
  width: 220,
  store: {
    runtimeEnvironments: [
      environment('studio', 'Studio server with a long name'),
      environment('lab', 'Lab box')
    ],
    visibleWorkspaceHostIds: ['local']
  },
  render: () => <Frame />
})
