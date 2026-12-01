import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorResult } from './connector-cloud-request'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import { localBotHomeFilesystem } from '../bots/bot-home'
import { readBotSlackIcon, writeBotSlackIcon } from '../bots/bot-slack-icon-store'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import { squarePng, shownIn } from './bot-avatar-sync.test-fixture'

let home: string | null = null
afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

it('leaves a drawn icon the cloud failed to take for the next real step, not the retry timer', async () => {
  vi.useFakeTimers()
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const folder = home
  const bot: Pick<
    Bot,
    'id' | 'folderWorkspaceId' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'slack' | 'github'
  > = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: '#1f2126',
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  await writeBotSlackIcon(
    localBotHomeFilesystem,
    folder,
    bot.id,
    botSlackIconLook(bot)!,
    squarePng(512)
  )
  let up = false
  let down = true
  let hold: Promise<void> | null = null
  const sent: unknown[] = []
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: {
        ...shownIn(folder),
        read: () => readBotSlackIcon(localBotHomeFilesystem, folder, bot)
      }
    },
    cloud: () => ({
      knownAccount: () => 'acct-1',
      call: async <T extends z.ZodType>(
        _path: string,
        body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        sent.push(body)
        await hold
        if (up) {
          return { ok: true, value: schema.parse(undefined) }
        }
        // Down, or not knowing the bot yet: neither may resend the drawing on a timer.
        return down
          ? { ok: false, status: 503, error: null, retryAfterMs: null }
          : { ok: false, status: 404, error: 'unknown_bot', retryAfterMs: null }
      }
    })
  })

  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ kind: 'upload' })
  // An outage: the retry timer never sends the icon's bytes again.
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(sent).toHaveLength(1)

  // A real step while the cloud doesn't know the bot: refused, and then not resent on its backoff.
  down = false
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
  expect(sent).toHaveLength(2)
  // Answering again or an outage ending doesn't resend a picture the cloud refused outright; a sign-in does.
  sync.retryOwed('answered')
  sync.retryOwed('recovered')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sent).toHaveLength(2)
  sync.retryOwed('signedIn')
  await vi.waitFor(() => expect(sent).toHaveLength(3))
  // The poll's outage ending while a refused picture is on its way doesn't send it again either.
  let releaseRefused = (): void => {}
  hold = new Promise((resolve) => (releaseRefused = resolve))
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(4))
  sync.retryOwed('recovered')
  hold = null
  releaseRefused()
  // Nothing more goes: a fifth send would have to come after the refusal's own file reads.
  await expect(
    vi.waitFor(() => expect(sent).toHaveLength(5), { timeout: 500, interval: 20 })
  ).rejects.toThrow()

  // A real step that comes while a send is on its way, which then fails, still gets its own try.
  down = true
  let release = (): void => {}
  hold = new Promise((resolve) => (release = resolve))
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(5))
  sync.changed()
  hold = null
  release()
  await vi.waitFor(() => expect(sent).toHaveLength(6))
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
  expect(sent).toHaveLength(6)

  // The cloud answering again resends it once; failing again, it waits for a real step, not the poll.
  sync.retryOwed('answered')
  await vi.waitFor(() => expect(sent).toHaveLength(7))
  await vi.advanceTimersByTimeAsync(60_000)
  sync.retryOwed('answered')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sent).toHaveLength(7)
  // A real step that fails gets its one resend on the cloud answering again; a sign-in or the poll's own
  // outage recovering always resends.
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(8))
  await vi.advanceTimersByTimeAsync(60_000)
  sync.retryOwed('answered')
  await vi.waitFor(() => expect(sent).toHaveLength(9))
  await vi.advanceTimersByTimeAsync(60_000)
  sync.retryOwed('signedIn')
  await vi.waitFor(() => expect(sent).toHaveLength(10))

  // A sign-in while the one resend is on its way: that resend failing still gets the sign-in's try.
  await vi.advanceTimersByTimeAsync(60_000)
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(11))
  await vi.advanceTimersByTimeAsync(60_000)
  let releaseResend = (): void => {}
  hold = new Promise((resolve) => (releaseResend = resolve))
  sync.retryOwed('answered')
  await vi.waitFor(() => expect(sent).toHaveLength(12))
  sync.retryOwed('signedIn')
  hold = null
  releaseResend()
  await vi.waitFor(() => expect(sent).toHaveLength(13))

  // A real step (any bot write) sends it.
  await vi.advanceTimersByTimeAsync(60_000)
  up = true
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(14))
  expect(sent[13]).toMatchObject({ kind: 'upload' })
  vi.useRealTimers()
})

it('saves a record whose save failed when a new drawing is stored, even if its upload hangs', async () => {
  let failing = true
  const onDisk = new Map<string, unknown>()
  const shownRecords = new BotSlackIconShownRecords({
    read: async () => null,
    write: async (botId, shown) => {
      if (failing) {
        throw new Error('disk full')
      }
      onDisk.set(botId, shown)
    },
    exists: () => true
  })
  const drawing = { account: 'a1b2', mascot: 'A1' }
  shownRecords.mark('bot-1', drawing)
  await new Promise((resolve) => setImmediate(resolve))
  shownRecords.answered()
  await new Promise((resolve) => setImmediate(resolve))
  failing = false
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: null,
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: { shownRecords, read: async () => null }
    },
    cloud: () => ({
      knownAccount: () => 'acct-1',
      // The new drawing's upload never answers.
      call: () => new Promise<never>(() => {})
    })
  })
  sync.iconStored('bot-1')
  await vi.waitFor(() => expect(onDisk.get('bot-1')).toEqual(drawing))
})
