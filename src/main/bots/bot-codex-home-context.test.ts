import { expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { ownerCodexHomeContext } from './bot-codex-home-context'

it('requires both the owning workspace and the owner Home, excluding delegated work', () => {
  const context = { model: 'example', window: 200000 }
  const bot = makeTestBot({
    chatSessionId: 'home',
    shares: [
      {
        kind: 'account',
        shareId: 'share',
        accountId: 'guest',
        name: 'Guest',
        email: 'guest@example.org',
        addedAt: 1,
        acceptedAt: 2,
        homeSessionId: 'guest-home'
      }
    ],
    launch: { model: 'example' },
    codexHomeContext: context
  })
  const limits = (sessionId: string, folder = 'w1', worker = false) =>
    ownerCodexHomeContext(
      [bot],
      {
        sessionId,
        provider: 'codex',
        location: {
          workspaceKind: 'folder',
          workspaceId: folderWorkspaceKey(folder),
          executionHostId: 'local',
          wslDistro: null
        }
      },
      () => worker
    )
  expect(limits('home')).toEqual(context)
  expect(limits('home', 'w2')).toBeUndefined()
  expect(limits('guest-home')).toBeUndefined()
  expect(limits('side')).toBeUndefined()
  expect(limits('home', 'w1', true)).toBeUndefined()
})
