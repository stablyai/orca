import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { type ConnectorResult, SIGNED_OUT } from './connector-cloud-request'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import { ConnectorCloud } from './connector-cloud'

it('sends a picture again to another account as it signs in, never again to the same one or while signed out', async () => {
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: null,
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  let account: string | null = 'acct-1'
  const sentAs: (string | null)[] = []
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: {
        shownRecords: new BotSlackIconShownRecords({
          read: async () => null,
          write: async () => {},
          exists: () => true
        }),
        read: async () => null
      }
    },
    cloud: () => ({
      knownAccount: () => account,
      call: async <T extends z.ZodType>(
        _path: string,
        _body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        sentAs.push(account)
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  sync.changed()
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1']))
  // Signed out, a bot write sends nothing again.
  account = null
  sync.changed()
  await new Promise((resolve) => setImmediate(resolve))
  expect(sentAs).toEqual(['acct-1'])
  // Another account's sign-in sends it, with no bot write.
  account = 'acct-2'
  sync.retryOwed('signedIn')
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1', 'acct-2']))
  sync.changed()
  sync.retryOwed('signedIn')
  await new Promise((resolve) => setImmediate(resolve))
  expect(sentAs).toEqual(['acct-1', 'acct-2'])
})

it('takes up the account a sign-in left while a sign-out was running', () => {
  let account: string | null = 'acct-1'
  const connector = new ConnectorCloud({
    userDataPath: join(tmpdir(), 'connector-cloud-no-such-profile'),
    origin: 'https://cloud.invalid',
    machine: {
      runtime: 'desktop',
      orcaVersion: 'test',
      hostName: () => 'test',
      seam: () => null,
      conversationHost: () => {
        throw new Error('unused conversation host')
      },
      bots: () => [],
      triggers: () => [],
      runTrigger: async () => false,
      wantsConnection: () => false,
      onHelloInputsChanged: () => {}
    },
    account: () => account,
    isFenced: () => false,
    mintFor: () => {
      throw new Error('not minted here')
    }
  })
  connector.signOutStarted()
  account = 'acct-2'
  connector.accountChanged()
  expect(connector.knownAccount()).toBeNull()
  connector.signOutFinished()
  expect(connector.knownAccount()).toBe('acct-2')
})

it('sends nothing and starts no timer for a look changed while signed out', async () => {
  vi.useFakeTimers()
  try {
    let bot = {
      id: 'bot-1',
      folderWorkspaceId: 'home-1',
      avatar: 'mascot:A1',
      avatarColor: '#1f2126',
      avatarOutfit: null,
      slack: { appId: 'A1', teamId: 'T1' },
      github: null
    }
    let calls = 0
    const sync = new BotAvatarSync({
      bots: {
        enabled: () => true,
        list: () => [bot],
        readAvatarImage: async () => null,
        slackIcons: {
          shownRecords: new BotSlackIconShownRecords({
            read: async () => null,
            write: async () => {},
            exists: () => true
          }),
          read: async () => null
        }
      },
      cloud: () => ({
        knownAccount: () => null,
        call: async () => {
          calls += 1
          return SIGNED_OUT
        }
      })
    })
    bot = { ...bot, avatarColor: '#ffffff' }
    sync.changed()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('leaves a picture the account must sign in again for to the sign-in, never the minute timer', async () => {
  vi.useFakeTimers()
  try {
    let bot = {
      id: 'bot-1',
      folderWorkspaceId: 'home-1',
      avatar: 'mascot:A1',
      avatarColor: '#1f2126',
      avatarOutfit: null,
      slack: { appId: 'A1', teamId: 'T1' },
      github: null
    }
    let calls = 0
    let refusing = true
    const sync = new BotAvatarSync({
      bots: {
        enabled: () => true,
        list: () => [bot],
        readAvatarImage: async () => null,
        slackIcons: {
          shownRecords: new BotSlackIconShownRecords({
            read: async () => null,
            write: async () => {},
            exists: () => true
          }),
          read: async () => null
        }
      },
      cloud: () => ({
        knownAccount: () => 'acct-1',
        call: async <T extends z.ZodType>(
          _path: string,
          _body: unknown,
          schema: T
        ): Promise<ConnectorResult<z.infer<T>>> => {
          calls += 1
          return refusing
            ? { ok: false, status: 403, error: 'recent_sign_in_required', retryAfterMs: null }
            : { ok: true, value: schema.parse(undefined) }
        }
      })
    })
    bot = { ...bot, avatarColor: '#ffffff' }
    sync.changed()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    refusing = false
    sync.retryOwed('signedIn')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2)
  } finally {
    vi.useRealTimers()
  }
})
