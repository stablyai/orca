// A bot list isn't read again while its computer is away, so a refused change would stay shown as saved.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { readHostBots, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing, stampBotHost } from './bot-catalog-snapshot'

beforeEach(() => clearRuntimeCompatibilityCache())
afterEach(() => {
  setBotHostListing({ hosts: [], updateNeeded: [] })
  vi.unstubAllGlobals()
})

it('shows the saved fallback agents again after the computer refused a change to them', async () => {
  const hostId = toRuntimeExecutionHostId('paired')
  const call = async ({ method }: { method: string }) =>
    method === 'status.get'
      ? createCompatibleRuntimeStatusResponse()
      : { id: method, ok: false, error: { code: 'unavailable', message: 'away' } }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
  const saved = {
    fallbackMode: 'own' as const,
    fallbackAgents: ['claude' as const],
    fallbackEntries: [{ agent: 'claude' as const, model: 'opus' }]
  }
  const bot = makeTestBot({ id: 'scout', ...saved })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] }, undefined, true)
  publishBots([stampBotHost(hostId, bot)], { threadReplies: false, webhooks: undefined }, hostId)
  await expect(updateBot({ id: bot.id, hostId }, { fallbackMode: 'off' })).rejects.toThrow('away')
  expect(readHostBots(hostId)[0]).toMatchObject(saved)
})
