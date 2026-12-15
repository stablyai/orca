// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  created,
  createParams,
  mocks,
  resetCreateMessageFixture
} from './structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from './structured-agent-session-launch'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { CODEX_PROFILE_SESSION_OPTION_ID } from '../../../../../shared/agent-launch/startup/codex-profile'

let restore: (() => void) | undefined
beforeEach(() => {
  restore = resetCreateMessageFixture()
  mocks.settings.agentLaunchChoices = {
    codex: { model: 'settings-model', options: { effort: 'high' } }
  }
})
afterEach(() => {
  delete mocks.settings.agentLaunchChoices
  cleanupCreateMessageFixture(restore)
})

const launch = (launchOptions: Record<string, string>) => {
  mocks.exactSupport.mockResolvedValue(true)
  mocks.call.mockImplementation(async () => created())
  startStructuredAgentLaunch('workspace-1', 'codex', {
    requestId: createNonSecureContextUuid(),
    executionHostId: 'local',
    prompt: 'opening text',
    launchOptions
  })
}

// The host runs the create's model over the profile's, so a remembered one would replace it.
it('starts a Codex profile chat without the Settings model or effort', async () => {
  launch({ [CODEX_PROFILE_SESSION_OPTION_ID]: 'local' })
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  const params = createParams()
  expect(params.optionsMode).toBe('replace-model-selection')
  expect(params.options).toMatchObject({ [CODEX_PROFILE_SESSION_OPTION_ID]: 'local' })
  expect(params.options).not.toHaveProperty('model')
  expect(params.options).not.toHaveProperty('effort')
  expect(params.firstMessage?.selection ?? {}).not.toHaveProperty('model')
  expect(params.firstMessage?.selection ?? {}).not.toHaveProperty('effort')
})

it('keeps a model picked for this profile launch', async () => {
  launch({ [CODEX_PROFILE_SESSION_OPTION_ID]: 'local', model: 'picked-model' })
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  expect(createParams().options).toMatchObject({ model: 'picked-model' })
})
