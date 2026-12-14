// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  created,
  createParams,
  mocks,
  resetCreateMessageFixture,
  target
} from './structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from './structured-agent-session-launch'
import { recordHostModelCatalogSnapshot } from '../../../runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const levels = (values: string[]) => values.map((value) => ({ value, label: value }))

let restore: (() => void) | undefined
beforeEach(() => {
  restore = resetCreateMessageFixture()
})
afterEach(() => cleanupCreateMessageFixture(restore))

it('creates an Antigravity chat with the settings level carried to its model', async () => {
  // Settings: Carbon at Medium. Flash offers only Low and High.
  recordHostModelCatalogSnapshot(target, 'antigravity', null, {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    defaultHoldsInEveryWorkspace: true,
    models: [
      {
        id: 'gemini-4-carbon',
        label: 'Carbon',
        isDefault: true,
        defaultEffort: 'medium',
        efforts: levels(['low', 'medium', 'high'])
      },
      { id: 'gemini-3.8-flash', label: 'Flash', isDefault: false, efforts: levels(['low', 'high']) }
    ]
  })
  mocks.call.mockImplementation(async () => created())
  startStructuredAgentLaunch('workspace-1', 'antigravity', {
    requestId: createNonSecureContextUuid(),
    executionHostId: 'local',
    prompt: 'opening text',
    launchOptions: { model: 'gemini-3.8-flash' }
  })
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  expect(createParams().options).toMatchObject({ model: 'gemini-3.8-flash', effort: 'low' })
})
