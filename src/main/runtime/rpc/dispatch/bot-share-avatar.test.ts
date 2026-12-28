import { expect, it, vi } from 'vitest'
import { uploadAvatar } from '#shared/bot-avatar'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from '../methods/bots'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'

it('serves a shared bot’s still, never the original animation, even on explicit request', async () => {
  const runtime = new OrcaRuntimeService()
  const botId = 'bot-shared'
  vi.spyOn(runtime.bots, 'list').mockReturnValue([makeTestBot({ id: botId })])
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
  const png = Buffer.from('poster')
  const variants = { working: 'original' }
  const avatar = uploadAvatar('motion-1')
  vi.spyOn(runtime.bots, 'readAvatarUpload').mockImplementation(async (_id, withVariants) => ({
    png,
    avatar,
    ...(withVariants && { variants })
  }))
  const params = { botId, withVariants: true }
  const shared = await dispatcher.dispatch(
    { id: 'r1', authToken: '', method: 'bots.avatar.read', params },
    {
      callerScope: { kind: 'bot-share', botId, accountId: 'acct-alice' },
      pairedDeviceId: 'share-device',
      clientKind: 'runtime'
    }
  )
  expect(shared.ok && shared.result).toEqual({ png: 'cG9zdGVy', avatar })
  const owner = await dispatcher.dispatch(
    { id: 'r2', authToken: '', method: 'bots.avatar.read', params },
    { clientKind: 'runtime' }
  )
  expect(owner.ok && owner.result).toEqual({ png: 'cG9zdGVy', avatar, variants })
})
