import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RuntimeEnvironmentRemoveDialog } from './runtime-environment-dialogs'

export const removeWithUnsavedFiles = defineFixture({
  width: 480,
  setup: () => {
    const nextApi: typeof window.api = Object.create(window.api)
    window.api = Object.assign(nextApi, {
      session: {
        ...window.api.session,
        listUnsavedServerFiles: async () => ['notes.md', 'build.sh']
      }
    })
  },
  render: () => (
    <RuntimeEnvironmentRemoveDialog
      pendingRemove={{
        id: 'gpu-runner',
        name: 'gpu-runner',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [
          {
            id: 'gpu-runner-ws',
            kind: 'websocket',
            label: 'WebSocket',
            endpoint: 'ws://192.0.2.13:6768'
          }
        ],
        preferredEndpointId: 'gpu-runner-ws'
      }}
      removingId={null}
      removeError={null}
      removingActiveServer={false}
      allowLocalRuntime
      onOpenChange={() => {}}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  )
})
