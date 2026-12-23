import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ORCAD_UPDATE_CHATS_RUNNING_CODE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
  type WslHostDeferredUpdate
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '../../ui/button'
import { WslHostsSection } from '../wsl/hosts/WslHostsSection'
import { ServerListRow, ServerRowChip } from './ServerListRow'

// The column layout still serves WSL hosts and MCP servers; Remote servers rows use inline status.
export const compactChippedRows = chippedRows(248)
export const minimumChippedRows = chippedRows(276)
export const chatDeferred = chippedRows(380, {
  candidateVersion: '1.9.0',
  code: ORCAD_UPDATE_CHATS_RUNNING_CODE,
  reason: 'A chat might be interrupted.',
  firstBlockingChatTitle: 'Review the release checklist',
  forceable: false
})

function chippedRows(
  width: number,
  deferredUpdate: WslHostDeferredUpdate = {
    candidateVersion: '1.9.0',
    code: ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
    reason: 'Started outside WSL host mode.',
    forceable: false
  }
): ReturnType<typeof defineFixture> {
  const wslHost: PublicKnownRuntimeEnvironment = {
    id: 'ubuntu',
    name: 'Ubuntu',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      { id: 'ubuntu-ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://192.0.2.16:6768' }
    ],
    preferredEndpointId: 'ubuntu-ws',
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
  }
  return defineFixture({
    width,
    store: {
      runtimeEnvironments: [wslHost],
      wslHostStatuses: {
        [wslHost.id]: {
          environmentId: wslHost.id,
          distro: 'Ubuntu',
          state: 'ready',
          detail: null,
          deferredUpdate
        }
      }
    },
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, {
        wslHosts: { getConnectOnLaunch: async () => ({}) }
      })
    },
    render: () => (
      <div className="space-y-4">
        <WslHostsSection onChanged={() => {}} />
        <div className="rounded-lg border border-border bg-card">
          <ServerListRow
            name="dev-box"
            chips={<ServerRowChip>SSH tunnel</ServerRowChip>}
            status={{ label: 'Connected', tone: 'success' }}
            primaryAction={
              <Button variant="outline" size="xs">
                Update
              </Button>
            }
            menuItems={<div>More</div>}
          />
        </div>
      </div>
    )
  })
}
