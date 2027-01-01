import { expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import {
  StructuredSessionCreates,
  type StructuredSessionCreatesHost
} from './structured-session-creates'

it('previews the paired copy with its own defaults even when the base chat remembers a model', () => {
  const settings = createGlobalSettingsFixture({
    agentCopies: [{ id: 'codex.blue', name: 'Blue', agent: 'codex', permission: 'ask' }],
    nativeChatSessionOptions: {
      codex: {
        interactive: { model: 'base-model', valuesByModel: { 'base-model': { effort: 'high' } } }
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview only reads the workspace settings.
  const host = {
    workspaces: { requireStore: () => ({ getSettings: () => settings }) }
  } as unknown as StructuredSessionCreatesHost
  const creates = new StructuredSessionCreates(host)
  expect(creates.launchSeedOptions('codex', 'chat')).toMatchObject({
    model: 'base-model',
    effort: 'high'
  })
  expect(creates.launchSeedOptions('codex', 'chat', 'codex.blue')).toEqual({
    permissionMode: 'ask'
  })
})
