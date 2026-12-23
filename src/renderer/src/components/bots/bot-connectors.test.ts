// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const answers = vi.hoisted((): Record<string, () => unknown> => ({}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { environmentId?: string }, method: string) =>
    answers[`${target.environmentId} ${method}`]?.()
}))

import { ACCOUNT_CONNECTORS, useBotConnectorAvailable } from './bot-connectors'

afterEach(cleanup)

const failed = (error: string) => () => ({ ok: false, error })
const discord = (allowed: boolean) => () => ({
  ok: true,
  value: { allowed, canInstall: true, accounts: [], defaultBotId: null, guilds: [] }
})
const unreachable = () => {
  throw new Error('offline')
}

async function offered(host: string, discordState: () => unknown): Promise<string[]> {
  answers[`${host} bots.linear.state`] = failed('signed_out')
  answers[`${host} bots.discord.state`] = discordState
  const { result } = renderHook(() => useBotConnectorAvailable(`runtime:${host}`))
  const ids = (): string[] =>
    ACCOUNT_CONNECTORS.filter(result.current)
      .map(({ id }) => id)
      .filter((id) => id === 'linear' || id === 'discord')
  expect(ids()).toEqual([])
  await waitFor(() => expect(ids()).toContain('linear'))
  return ids()
}

it('hides Discord only when the cloud has it off or refuses the account', async () => {
  expect(await offered('signed-out', failed('signed_out'))).toEqual(['discord', 'linear'])
  expect(await offered('unreachable', unreachable)).toEqual(['discord', 'linear'])
  expect(await offered('allowed', discord(true))).toEqual(['discord', 'linear'])
  expect(await offered('off', failed('discord_off'))).toEqual(['linear'])
  expect(await offered('refused', discord(false))).toEqual(['linear'])
})
