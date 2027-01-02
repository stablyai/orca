// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots, readHostBots, setBotHostListing } from './bot-catalog-snapshot'
import { isLarkTopicMentionSaving, updateBot } from './bot-catalog'
import type { Bot } from '#shared/bot-types'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const APP_ID = 'cli_a1b2c3d4e5f60001'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot topic-mention rollback reads only these fields.
const BASE_BOT = {
  id: 'bot-1',
  name: 'Scout',
  hostId: 'local',
  folderWorkspaceId: 'home-1',
  members: [],
  createdAt: 1,
  larkApps: [{ appId: APP_ID, region: 'feishu' as const, botName: 'Scout' }]
} as unknown as Bot

const readFlag = (): boolean | undefined =>
  readHostBots('local')
    .find((entry) => entry.id === BASE_BOT.id)
    ?.larkApps?.find((app) => app.appId === APP_ID)?.requireMentionInGroupTopics

let pendingUpdates: Deferred<{
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}>[]

beforeEach(() => {
  pendingUpdates = []
  setBotHostListing(
    { hosts: [{ hostId: 'local', state: 'offline' }], updateNeeded: [] },
    undefined,
    true
  )
  publishBots([BASE_BOT], { threadReplies: false, webhooks: undefined })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('api', {
    runtime: {
      call: ({ method }: { method: string }) => {
        if (method === 'bots.update') {
          const next = deferred<{
            ok: boolean
            result?: unknown
            error?: { code: string; message: string }
          }>()
          pendingUpdates.push(next)
          return next.promise
        }
        return Promise.resolve({ ok: false, error: { code: 'offline', message: 'offline' } })
      }
    }
  })
})

afterEach(() => {
  setBotHostListing({ hosts: [], updateNeeded: [] })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('restores the host-confirmed larkTopicMention value when overlapping offline saves reject out of order', async () => {
  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(false)

  const enableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: true }
  })
  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(true)
  expect(readFlag()).toBe(true)

  const disableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: false }
  })
  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(true)
  expect(readFlag()).toBeUndefined()

  pendingUpdates[0]!.resolve({ ok: false, error: { code: 'offline', message: 'host offline' } })
  await expect(enableSave).rejects.toThrow()
  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(true)

  pendingUpdates[1]!.resolve({ ok: false, error: { code: 'offline', message: 'host offline' } })
  await expect(disableSave).rejects.toThrow()

  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(false)
  expect(readFlag()).toBeUndefined()
})

it('applies the host-confirmed larkTopicMention value when one overlapping save succeeds and the other fails', async () => {
  const enableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: true }
  })
  const disableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: false }
  })

  pendingUpdates[1]!.resolve({ ok: false, error: { code: 'offline', message: 'host offline' } })
  await expect(disableSave).rejects.toThrow()
  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(true)

  pendingUpdates[0]!.resolve({
    ok: true,
    result: {
      bot: {
        ...BASE_BOT,
        larkApps: [
          { appId: APP_ID, region: 'feishu', botName: 'Scout', requireMentionInGroupTopics: true }
        ]
      }
    }
  })
  await enableSave

  expect(isLarkTopicMentionSaving(BASE_BOT, APP_ID)).toBe(false)
  expect(readFlag()).toBe(true)
})

it('keeps the newest confirmed larkTopicMention value on out-of-order replies and shares pending state per app across remounted refs', async () => {
  const APP_OTHER = 'cli_a1b2c3d4e5f60002'
  const enableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: true }
  })
  const disableSave = updateBot(BASE_BOT, {
    larkTopicMention: { appId: APP_ID, requireMentionInGroupTopics: false }
  })

  // A remounted caller reading with a fresh BotRef sees the same in-flight save, scoped per app.
  const remountedRef = { hostId: BASE_BOT.hostId, id: BASE_BOT.id }
  expect(isLarkTopicMentionSaving(remountedRef, APP_ID)).toBe(true)
  expect(isLarkTopicMentionSaving(remountedRef, APP_OTHER)).toBe(false)

  // Newer disable save lands first; stale older enable reply lands second and must not overwrite it.
  pendingUpdates[1]!.resolve({
    ok: true,
    result: {
      bot: {
        ...BASE_BOT,
        larkApps: [{ appId: APP_ID, region: 'feishu', botName: 'Scout' }]
      }
    }
  })
  await disableSave
  expect(isLarkTopicMentionSaving(remountedRef, APP_ID)).toBe(true)
  expect(readFlag()).toBeUndefined()

  pendingUpdates[0]!.resolve({
    ok: true,
    result: {
      bot: {
        ...BASE_BOT,
        larkApps: [
          { appId: APP_ID, region: 'feishu', botName: 'Scout', requireMentionInGroupTopics: true }
        ]
      }
    }
  })
  await enableSave

  expect(isLarkTopicMentionSaving(remountedRef, APP_ID)).toBe(false)
  expect(readFlag()).toBeUndefined()
})
