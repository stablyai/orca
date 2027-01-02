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

const saved = {
  fallbackMode: 'own' as const,
  fallbackAgents: ['claude' as const],
  fallbackEntries: [{ agent: 'claude' as const, model: 'opus' }]
}

/** A bot on a paired computer whose updates stay unanswered until the test refuses them, in order. */
function botOnPairedHost() {
  const hostId = toRuntimeExecutionHostId('paired')
  const refusals: (() => void)[] = []
  const call = async ({ method }: { method: string }) =>
    method === 'status.get'
      ? createCompatibleRuntimeStatusResponse()
      : method === 'bots.update'
        ? new Promise((resolve) => refusals.push(() => resolve(refused(method))))
        : refused(method)
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
  const bot = makeTestBot({ id: 'scout', ...saved })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] }, undefined, true)
  publishBots([stampBotHost(hostId, bot)], { threadReplies: false, webhooks: undefined }, hostId)
  return { ref: { id: bot.id, hostId }, refusals, shown: () => readHostBots(hostId)[0] }
}

const refused = (method: string) => ({
  id: method,
  ok: false,
  error: { code: 'unavailable', message: 'away' }
})

it('shows the saved fallback agents again after the computer refused a change to them', async () => {
  const { ref, refusals, shown } = botOnPairedHost()
  const update = expect(updateBot(ref, { fallbackMode: 'off' })).rejects.toThrow('away')
  await vi.waitFor(() => expect(refusals).toHaveLength(1))
  refusals[0]!()
  await update
  expect(shown()).toMatchObject(saved)
})

it('keeps a newer fallback change when an older one is refused, and the saved one when both are', async () => {
  const { ref, refusals, shown } = botOnPairedHost()
  const older = expect(updateBot(ref, { fallbackMode: 'off' })).rejects.toThrow('away')
  await vi.waitFor(() => expect(refusals).toHaveLength(1))
  const newer = expect(
    updateBot(ref, { fallbackMode: 'own', fallbackAgents: ['codex'] })
  ).rejects.toThrow('away')
  await vi.waitFor(() => expect(refusals).toHaveLength(2))
  refusals[0]!()
  await older
  expect(shown()).toMatchObject({ fallbackMode: 'own', fallbackAgents: ['codex'] })
  refusals[1]!()
  await newer
  expect(shown()).toMatchObject(saved)
})
