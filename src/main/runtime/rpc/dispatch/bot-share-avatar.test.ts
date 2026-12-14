import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from '../methods/bots'
import { makeTestBot } from '../../../bots/bot.test-fixture'

it('serves a shared bot’s still, never the original animation, even on explicit request', async () => {
  const runtime = new OrcaRuntimeService()
  const botId = 'bot-shared'
  vi.spyOn(runtime.bots, 'list').mockReturnValue([makeTestBot({ id: botId })])
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
  const png = Buffer.from('poster')
  const variants = { working: 'original' }
  vi.spyOn(runtime.bots, 'readAvatarImage').mockResolvedValue(png)
  vi.spyOn(runtime.bots, 'readAvatarVariants').mockResolvedValue(variants)
  const params = { botId, withVariants: true }
  const shared = await dispatcher.dispatch(
    { id: 'r1', authToken: '', method: 'bots.avatar.read', params },
    {
      callerScope: { kind: 'bot-share', botId, accountId: 'acct-alice' },
      pairedDeviceId: 'share-device',
      clientKind: 'runtime'
    }
  )
  expect(shared.ok && shared.result).toEqual({ png: 'cG9zdGVy' })
  const owner = await dispatcher.dispatch(
    { id: 'r2', authToken: '', method: 'bots.avatar.read', params },
    { clientKind: 'runtime' }
  )
  expect(owner.ok && owner.result).toEqual({ png: 'cG9zdGVy', variants })
})
