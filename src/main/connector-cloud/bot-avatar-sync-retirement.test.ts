import { expect, it } from 'vitest'
import type * as z from 'zod'
import type { ConnectorBotAvatarRequest } from '../../shared/connector-bot-slack-contract'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import type { ConnectorResult } from './connector-cloud-request'

it('retires a picture read when bots turn off and releases the slot for the next enable', async () => {
  const read = Promise.withResolvers<Buffer | null>()
  let enabled = true
  let published: ConnectorBotAvatarRequest | null = null
  const shownRecords = new BotSlackIconShownRecords({
    read: async () => null,
    write: async () => {},
    exists: () => true
  })
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'upload:version-1',
    avatarColor: null,
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => enabled,
      list: () => [bot],
      readAvatarImage: () => read.promise,
      slackIcons: { read: async () => null, shownRecords }
    },
    cloud: () => ({
      knownAccount: () => 'account',
      call: async <T extends z.ZodType>(
        _path: string,
        body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        // The provider retains the picture published on its PUT route.
        published = JSON.parse(JSON.stringify(body))
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })

  sync.changed()
  enabled = false
  sync.changed()
  read.resolve(Buffer.from('picture'))
  await shownRecords.finalSave()
  expect(published).toBeNull()

  enabled = true
  sync.changed()
  await shownRecords.finalSave()
  expect(published).toEqual({ v: 1, kind: 'upload', version: 'version-1', png: 'cGljdHVyZQ==' })
})
