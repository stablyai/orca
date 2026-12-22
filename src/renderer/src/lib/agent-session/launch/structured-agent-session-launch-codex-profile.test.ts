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
import { getStructuredAgentSessionLaunchFailure } from './structured-agent-session-launch-registry'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  CODEX_PROFILE_HOME_BINDING_OPTION_ID,
  CODEX_PROFILE_SESSION_OPTION_ID
} from '../../../../../shared/agent-launch/startup/codex-profile'
import { getStructuredAgentSessionLaunchSelection } from './structured-agent-session-launch-options'
import { firstFrameOptionState } from '@/components/native-chat/session/options/structured/structured-agent-session-option-first-frame'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../../../../../shared/agent-session/options/view/structured-agent-session-option-view'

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
  const picked = {
    [CODEX_PROFILE_SESSION_OPTION_ID]: 'local',
    [CODEX_PROFILE_HOME_BINDING_OPTION_ID]: 'a'.repeat(64)
  }
  launch(picked)
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  const params = createParams()
  expect(params.optionsMode).toBe('replace-model-selection')
  expect(params.options).toMatchObject(picked)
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

// Before the host's first options answer, a send carries what the seed shows.
it('sends no Settings model or effort from a Codex profile chat before its options arrive', () => {
  mocks.call.mockImplementation(() => new Promise(() => {}))
  const { sessionId } = startStructuredAgentLaunch('workspace-1', 'codex', {
    requestId: createNonSecureContextUuid(),
    executionHostId: 'local',
    launchOptions: { [CODEX_PROFILE_SESSION_OPTION_ID]: 'local' }
  })
  const selection = getStructuredAgentSessionLaunchSelection(sessionId)
  const firstFrame = firstFrameOptionState(
    'codex',
    { kind: 'local' },
    { newLaunch: true, seedsModel: selection?.seed?.model !== undefined }
  )
  const view = structuredAgentSessionOptionView(
    firstFrame,
    selection?.seed,
    {},
    selection?.explicit
  )
  const sent = structuredAgentSessionMessageSendControl(view, true).selection ?? {}
  expect(selection?.seed).not.toHaveProperty('model')
  expect(sent).not.toHaveProperty('model')
  expect(sent).not.toHaveProperty('effort')
})

it('refuses a profile when only options mode is unsupported', async () => {
  mocks.exactSupport.mockResolvedValue(true)
  mocks.supportsMode.mockResolvedValue(false)
  mocks.call.mockImplementation(async () => created())
  const { sessionId, launchResult } = startStructuredAgentLaunch('workspace-1', 'codex', {
    requestId: createNonSecureContextUuid(),
    executionHostId: 'local',
    launchOptions: { profile: 'local' }
  })
  await expect(launchResult).rejects.toThrow(/unsupported/)
  expect(getStructuredAgentSessionLaunchFailure('workspace-1', sessionId)?.causeText).toContain(
    'Profile chats are unsupported'
  )
})
