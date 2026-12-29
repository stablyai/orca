import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

function makeBot(larkApps: Bot['larkApps'] = []): Bot {
  return {
    id: 'bot-scout',
    name: 'Scout',
    agent: 'claude-sonnet' as Bot['agent'],
    larkApps,
    members: [],
    shareViewer: false
  } as unknown as Bot
}

function makeCtx(opts: {
  caller?: RpcContext['caller']
  bots?: Bot[]
} = {}): RpcContext {
  const bots = opts.bots ?? [makeBot()]
  return {
    caller: opts.caller,
    runtime: {
      parts: {
        bots: {
          records: {
            list: () => bots,
            update: async () => bots[0]!,
            workChoices: () => null
          }
        }
      }
    }
  } as unknown as RpcContext
}

describe('bots.update larkApps owner guard', () => {
  it('rejects non-owner (agent CLI) larkApps.askPolicy changes through bots.update', async () => {
    const ctx = makeCtx({
      caller: { kind: 'local-cli' },
      bots: [makeBot([{ appId: 'cli_test', region: 'feishu' }])]
    })
    await expect(
      updateBot(
        {
          botId: 'bot-scout',
          botToken: '',
          updates: {
            larkApps: [{ appId: 'cli_test', region: 'feishu', askPolicy: 'all' }]
          }
        },
        ctx
      )
    ).rejects.toThrow(/owner/)
  })

  it('allows owner (desktop user) larkApps changes through bots.update', async () => {
    const ctx = makeCtx({
      caller: undefined,
      bots: [makeBot([{ appId: 'cli_test', region: 'feishu' }])]
    })
    // ownerOnly does not throw for non-agent callers, so updateBot proceeds
    // past the guard. The test verifies it reaches changedBotAnswer without
    // hitting the owner gate.
    await expect(
      updateBot(
        {
          botId: 'bot-scout',
          botToken: '',
          updates: {
            larkApps: [{ appId: 'cli_test', region: 'feishu', askPolicy: 'all' }]
          }
        },
        ctx
      )
    ).resolves.toBeDefined()
  })
})