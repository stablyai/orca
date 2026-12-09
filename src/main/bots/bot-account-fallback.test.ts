import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { AutomationCreate } from '../../shared/rpc-contract/automations/automation-params'
import { RUNTIME_AUTOMATION_PATCH_KEYS } from '../runtime/integrations/automations/runtime-automation-patch-keys'
import { botAccountPatchFields } from '../../shared/bots/bot-launch'
import { z } from 'zod'

const patch = z.object(botAccountPatchFields())

describe('accountFallback', () => {
  it('is set to host or cleared with an empty string on a bot update', () => {
    expect(patch.parse({ account: 'work@example.com', accountFallback: 'host' })).toEqual({
      account: 'work@example.com',
      accountFallback: 'host'
    })
    expect(patch.parse({ accountFallback: '' })).toEqual({ accountFallback: undefined })
    expect(patch.parse({})).toEqual({})
    expect(patch.safeParse({ accountFallback: 'pool' }).success).toBe(false)
  })

  it('applies to a stored bot the way account does', async () => {
    const { applyBotUpdates } = await import('../../shared/rpc-contract/bots-params')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyBotUpdates reads only the fields it merges
    const bot = { id: 'b', members: [], account: 'a1', accountFallback: 'host' } as unknown as Bot
    expect(applyBotUpdates(bot, { accountFallback: undefined, account: '' })).toMatchObject({
      account: '',
      accountFallback: undefined
    })
  })

  it('reaches a stored automation through create and update', () => {
    expect(RUNTIME_AUTOMATION_PATCH_KEYS).toEqual(
      expect.arrayContaining(['account', 'accountFallback'])
    )
    expect(Object.keys(AutomationCreate.shape)).toEqual(
      expect.arrayContaining(['account', 'accountFallback'])
    )
  })
})
