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
import { holdStructuredAgentSessionLaunchOption } from './structured-agent-session-launch-options'
import { recordHostModelCatalogSnapshot } from '../../../runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const levels = (values: string[]) => values.map((value) => ({ value, label: value }))

let restore: (() => void) | undefined
beforeEach(() => {
  restore = resetCreateMessageFixture()
})
afterEach(() => {
  delete mocks.settings.nativeChatSessionOptions
  cleanupCreateMessageFixture(restore)
})

const codexCases: { name: string; launchOptions?: Record<string, string>; heldModel?: string }[] = [
  { name: 'untouched' },
  { name: 'permission only', launchOptions: { permissionMode: 'full-access' } },
  { name: 'plan only', launchOptions: { interactionMode: 'plan' } },
  { name: 'explicit model', launchOptions: { model: 'gpt-6.3-astra' } },
  { name: 'held model', heldModel: 'gpt-6.3-astra' }
]

it.each(codexCases)(
  'only pins a chosen Codex model on the opening prompt ($name)',
  async (input) => {
    mocks.settings.nativeChatSessionOptions = { codex: { interactive: { model: 'gpt-6-luna' } } }
    mocks.exactSupport.mockResolvedValue(true)
    mocks.call.mockImplementation(async () => created())
    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: 'local',
      prompt: 'opening text',
      launchOptions: input.launchOptions
    })
    if (input.heldModel) {
      void holdStructuredAgentSessionLaunchOption(launch.sessionId, 'model', input.heldModel)
    }
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
    const { firstMessage, options } = createParams()
    expect(firstMessage?.body).toBeDefined()
    if (input.launchOptions) {
      expect(options).toMatchObject(input.launchOptions)
    }
    if (input.heldModel || input.launchOptions?.model) {
      expect(firstMessage?.selection?.model).toBe('gpt-6.3-astra')
    } else {
      expect(options?.model).toBeUndefined()
      expect(firstMessage).not.toHaveProperty('selection')
    }
  }
)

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
