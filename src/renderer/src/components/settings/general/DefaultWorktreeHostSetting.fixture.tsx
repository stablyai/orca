import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { DefaultWorktreeHostSetting } from './DefaultWorktreeHostSetting'

const REMOTE_SERVER = toRuntimeExecutionHostId('devbox-gpu')
const REMOVED_HOST = toRuntimeExecutionHostId('removed-box')

function Demo({ initialHostId }: { initialHostId: ExecutionHostId | null }) {
  const baseSettings = useAppStoreKey('settings')!
  const [defaultWorktreeHostId, setDefaultWorktreeHostId] = useState<ExecutionHostId | null>(
    initialHostId
  )
  const settings = { ...baseSettings, defaultWorktreeHostId }
  return (
    <div className="settings-view-shell p-4">
      <SettingsGroup title="Workspaces">
        <DefaultWorktreeHostSetting
          settings={settings}
          updateSettings={(updates) => {
            if ('defaultWorktreeHostId' in updates) {
              setDefaultWorktreeHostId(updates.defaultWorktreeHostId ?? null)
            }
          }}
        />
      </SettingsGroup>
    </div>
  )
}

const FIXTURE_STORE = {
  runtimeEnvironments: [
    {
      id: 'devbox-gpu',
      name: 'devbox-gpu',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      endpoints: [
        {
          id: 'devbox-gpu-ws',
          kind: 'websocket' as const,
          label: 'WebSocket',
          endpoint: 'wss://devbox-gpu.local:9443'
        }
      ],
      preferredEndpointId: 'devbox-gpu-ws'
    }
  ],
  sshTargetLabels: new Map([['prod-builder', 'prod-builder']])
}

export const defaultSelected = defineFixture({
  width: 680,
  store: FIXTURE_STORE,
  render: () => <Demo initialHostId={REMOTE_SERVER} />
})

export const dropdownOpen = defineFixture({
  width: 680,
  store: FIXTURE_STORE,
  render: () => <Demo initialHostId={REMOTE_SERVER} />,
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('button[role="combobox"]')
    trigger?.click()
  }
})

export const unavailableHost = defineFixture({
  width: 680,
  store: FIXTURE_STORE,
  render: () => <Demo initialHostId={REMOVED_HOST} />
})
