import { expect, it } from 'vitest'
import type * as z from 'zod'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import { makeTestBot } from '../bots/bot.test-fixture'
import { BotSlackIconShownRecords, type BotSlackIconShown } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import { SIGNED_OUT, type ConnectorResult } from './connector-cloud-request'

it('joins an outgoing image read and receipt before admitting the next profile account', async () => {
  const bot = makeTestBot({ avatar: 'mascot:A1', slack: { appId: 'A1', teamId: 'T1' } })
  const outgoingRead = Promise.withResolvers<{ look: string; png: Buffer } | null>()
  const readStarted = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  const requests: { account: string; body: unknown }[] = []
  let account: string | null = 'A'
  let firstRead = true
  let receipt: BotSlackIconShown | null = null
  const shownRecords = new BotSlackIconShownRecords({
    read: async () => receipt,
    write: async (_id, next) => {
      receipt = next
    },
    exists: () => true
  })
  const nextPicture = Buffer.from('B-private-picture')
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: {
        shownRecords,
        read: async () => {
          if (firstRead) {
            firstRead = false
            readStarted.resolve()
            return outgoingRead.promise
          }
          return { look: botSlackIconLook(bot)!, png: nextPicture }
        }
      }
    },
    cloud: () => ({
      knownAccount: () => account,
      call: async <T extends z.ZodType>(
        _path: string,
        body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        if (!account) {
          return SIGNED_OUT
        }
        requests.push({ account, body })
        sent.resolve()
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  sync.changed()
  await readStarted.promise
  const held = sync.holdForProfileSwitch()
  const turn = Promise.withResolvers<string>()
  setImmediate(() => turn.resolve('held'))
  const admission = await Promise.race([held.settled.then(() => 'settled'), turn.promise])
  expect(admission).toBe('held')
  account = null
  outgoingRead.resolve({ look: botSlackIconLook(bot)!, png: Buffer.from('A-private-picture') })
  await held.settled
  expect(requests).toEqual([])
  account = 'B'
  held.resume()
  await sent.promise
  await shownRecords.finalSave()
  await shownRecords.settled()
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ account: 'B', body: { png: nextPicture.toString('base64') } })
  expect(receipt).toEqual({ account: BotSlackIconShownRecords.accountKey('B'), mascot: 'A1' })
})
