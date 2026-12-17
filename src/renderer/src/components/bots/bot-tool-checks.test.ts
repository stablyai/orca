// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotTools } from './bot-tool-checks'

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
    a.hostId === b.hostId && a.id === b.id,
  callBotRpc: async (_bot: unknown, method: string) =>
    method === 'bots.tools.problems'
      ? {
          problems: {
            refused: { kind: 'failed', detail: 'taken' },
            other: { kind: 'unconfirmed' }
          }
        }
      : {
          own: [
            { name: 'refused', detail: 'https://refused', remote: true },
            { name: 'other', detail: 'https://other', remote: true }
          ]
        }
}))
vi.mock('@/lib/bot-catalog-read', () => ({ useBots: () => [], readHostBots: () => [] }))

afterEach(cleanup)

it('gives a reason to a tool the finished check left unconfirmed', async () => {
  const { result } = renderHook(() => useBotTools({ hostId: 'local', id: 'bot' }, 'apps'))
  await waitFor(() =>
    expect(result.current.view).toMatchObject({
      problems: {
        refused: { kind: 'failed', detail: 'taken' },
        other: { kind: 'unconfirmed', detail: expect.any(String) }
      }
    })
  )
})
