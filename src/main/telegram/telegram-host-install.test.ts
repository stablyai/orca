import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { installTelegramHost } from './telegram-host-install'
import type { TelegramHostService } from './telegram-host-service'

const bot = (withTelegram: boolean): Bot =>
  BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    ...(withTelegram
      ? { telegramBots: [{ telegramBotId: '123456', botUsername: 'scout_a8f29c10fe_bot' }] }
      : {})
  })

describe('installTelegramHost', () => {
  const dirs: string[] = []
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-host-install-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stays completely dark when switch is OFF even with configured bots', async () => {
    const loadService = vi.fn()
    const onInstance = vi.fn()
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(true)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => false,
      onInstance,
      loadService
    })
    expect(await installed.ensureStarted()).toEqual({ status: 'off' })
    expect(loadService).not.toHaveBeenCalled()
    expect(onInstance).not.toHaveBeenCalled()
  })

  it('defers loading until ensureStarted when no bot has Telegram configured', async () => {
    const start = vi.fn().mockResolvedValue(undefined)
    const stop = vi.fn()
    class FakeService {
      start = start
      stop = stop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor for lazy loader check
    const Ctor = FakeService as unknown as new () => TelegramHostService
    const loadService = vi.fn().mockResolvedValue({ TelegramHostService: Ctor })
    const onInstance = vi.fn()
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(false)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => true,
      onInstance,
      loadService
    })
    expect(loadService).not.toHaveBeenCalled()
    expect(await installed.ensureStarted({ ifConfigured: true })).toEqual({ status: 'idle' })
    expect(loadService).not.toHaveBeenCalled()
    const started = await installed.ensureStarted()
    expect(started.status).toBe('ready')
    expect(start).toHaveBeenCalledTimes(1)
    if (started.status === 'ready') {
      expect(onInstance).toHaveBeenCalledWith(started.host)
    }
    installed.stop()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(onInstance).toHaveBeenLastCalledWith(null)
  })

  it('stops a host whose start failed, so its pollers do not outlive it', async () => {
    const stop = vi.fn()
    class FailingService {
      start = vi.fn().mockRejectedValue(new Error('connectors_disabled'))
      stop = stop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake constructor whose start rejects
    const Ctor = FailingService as unknown as new () => TelegramHostService
    const installed = installTelegramHost({
      deps: {
        userDataPath: makeDir(),
        getBots: () => [bot(false)],
        seam: () => null,
        host: () => ({})
      },
      isEnabled: () => true,
      onInstance: vi.fn(),
      loadService: vi.fn().mockResolvedValue({ TelegramHostService: Ctor })
    })
    expect(await installed.ensureStarted()).toEqual({
      status: 'failed',
      reason: 'host_start_failed'
    })
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
