import { expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { createLaunchSeedSelector, hostLaunchSeedRequest } from './new-chat-preview'

it('previews the local copy without inheriting the last interactive base model', () => {
  const settings = createGlobalSettingsFixture({
    agentCopies: [
      { id: 'codex.blue', name: 'Blue', agent: 'codex', permission: 'ask' },
      {
        id: 'codex.red',
        name: 'Red',
        agent: 'codex',
        choices: { model: 'copy-model', options: { effort: 'low' } }
      }
    ],
    nativeChatSessionOptions: {
      codex: {
        interactive: { model: 'base-model', valuesByModel: { 'base-model': { effort: 'high' } } }
      }
    }
  })
  expect(createLaunchSeedSelector('codex')(settings)).toMatchObject({ model: 'base-model' })
  expect(createLaunchSeedSelector('codex', 'codex.blue')(settings)).toEqual({
    permissionMode: 'ask'
  })
  expect(createLaunchSeedSelector('codex', 'codex.red')(settings)).toMatchObject({
    model: 'copy-model',
    effort: 'low'
  })
  expect(createLaunchSeedSelector('codex', 'codex.deleted')(settings)).toBeUndefined()
})

it('requests the remote copy and keeps its preview separate from other copies', () => {
  const host = { kind: 'environment', environmentId: 'server' } as const
  const request = hostLaunchSeedRequest(host, 'path:/repo', 'codex', 'codex.blue')
  expect(request?.params).toEqual({
    worktree: 'path:/repo',
    agent: 'codex',
    agentCopy: 'codex.blue'
  })
  expect(request?.key).not.toBe(
    hostLaunchSeedRequest(host, 'path:/repo', 'codex', 'codex.red')?.key
  )
})
