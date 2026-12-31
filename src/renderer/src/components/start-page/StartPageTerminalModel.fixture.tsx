import { defineFixture } from '../../component-fixtures/component-fixture'
import { recordHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { FRAME, noop, StartPage } from './start-page-fixture-form'

/** The host's list arrives while the menu is closed. */
async function listModels(target: RuntimeClientTarget): Promise<void> {
  recordHostModelCatalogSnapshot(target, 'claude', '', {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: [{ id: 'claude-fable-5-2', label: 'Fable 5.2', isDefault: true, efforts: [] }]
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
}

export const unpicked = defineFixture({
  ...FRAME,
  render: () => <StartPage page={{ modelPill: undefined }} />,
  interact: () => listModels({ kind: 'local' })
})
export const unpickedOnServer = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      page={{ modelPill: undefined }}
      agentSurfaceRows={{
        model: {
          state: 'settled',
          rows: [{ kind: 'cli', agent: 'claude', chat: true }],
          detection: {
            detectedIds: ['claude'],
            isLoading: false,
            detectionFailed: false,
            isRefreshing: false,
            needsServerUpdate: false,
            refresh: async () => []
          },
          pickerContext: {
            workspace: { kind: 'floating', executionHostId: 'runtime:fixture-box' },
            executionHostId: 'runtime:fixture-box',
            settings: {},
            key: 'fixture-box'
          }
        },
        selection: { ready: true, cli: false, choice: undefined },
        surface: undefined,
        contextKey: undefined,
        onPick: noop
      }}
    />
  ),
  interact: () => listModels({ kind: 'environment', environmentId: 'fixture-box' })
})
