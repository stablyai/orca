import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../runtime/rpc/core'
import { makeTestBot } from '../bot.test-fixture'
import { botShareScopedView } from './bot-share-scoped-view'

describe('teammate roster launch', () => {
  it('leaves the owner’s saved launch out and does not assert a default', () => {
    const bot = makeTestBot({
      id: 'bot-shared',
      launch: { model: 'owner/secret-model', options: { effort: 'high' } }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shared roster view only reads runtime.bots.list.
    const context = {
      callerScope: { kind: 'bot-share', botId: bot.id, accountId: 'acct-alice' },
      runtime: { bots: { list: () => [bot] } }
    } as unknown as Pick<RpcContext, 'callerScope' | 'runtime'>
    const view = botShareScopedView(context)

    expect(view?.['bots.roster']()).toEqual([
      {
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        paused: bot.paused,
        specialty: null,
        linked: []
      }
    ])
  })
})
