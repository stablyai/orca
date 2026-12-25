// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotOwnTool, BotToolProblem } from '../../../../../shared/bot-tools'
import { useBotTools } from './bot-tool-checks'

const app = (name: string, detail = `https://${name}`): BotOwnTool => ({
  name,
  detail,
  remote: true
})
let own: BotOwnTool[] = []
let checks: PromiseWithResolvers<{ problems: Record<string, BotToolProblem> }>[] = []
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
    a.hostId === b.hostId && a.id === b.id,
  callBotRpc: async (_bot: unknown, method: string) => {
    if (method !== 'bots.tools.problems') {
      return { own }
    }
    const check = Promise.withResolvers<{ problems: Record<string, BotToolProblem> }>()
    checks.push(check)
    return check.promise
  }
}))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => [], readHostBots: () => [] }))

afterEach(() => {
  cleanup()
  checks = []
})

it('gives a reason to a tool the finished check left unconfirmed', async () => {
  own = [app('refused'), app('other')]
  const { result } = renderHook(() => useBotTools({ hostId: 'local', id: 'bot' }, 'apps'))
  await waitFor(() => expect(checks).toHaveLength(1))
  await act(async () =>
    checks[0]!.resolve({
      problems: { refused: { kind: 'failed', detail: 'taken' }, other: { kind: 'unconfirmed' } }
    })
  )
  expect(result.current.view).toMatchObject({
    problems: {
      refused: { kind: 'failed', detail: 'taken' },
      other: { kind: 'unconfirmed', detail: expect.any(String) }
    }
  })
})

it.each(['before', 'after'])(
  'keeps results only for tools an outside change left alone, %s the check ends',
  async (when) => {
    const bot = { hostId: 'local' as const, id: `changed-${when}` }
    own = [app('same'), app('edited'), app('healthy')]
    const page = renderHook(() => useBotTools(bot, 'check'))
    const badge = renderHook(() => useBotTools(bot, 'finished'))
    await waitFor(() => expect(checks).toHaveLength(1))
    const change = () => {
      own = [
        app('same'),
        app('edited', 'https://moved'),
        app('healthy'),
        app('added'),
        app('reported')
      ]
      emitBotsChangedWindowEvent('local', { botIds: [bot.id], kinds: ['settings'] })
    }
    // The host reads its configuration later than the page's list, so it can report a tool that list lacks.
    const finish = () =>
      checks[0]!.resolve({
        problems: {
          same: { kind: 'sign-in' },
          edited: { kind: 'sign-in' },
          reported: { kind: 'sign-in' }
        }
      })
    await act(async () => (when === 'before' ? change() : finish()))
    await act(async () => (when === 'before' ? finish() : change()))

    const waiting = { kind: 'unconfirmed', detail: expect.any(String) }
    expect(page.result.current.view).toMatchObject({ status: 'ready', tools: { own } })
    expect(page.result.current.view).toHaveProperty('problems', {
      same: { kind: 'sign-in' },
      edited: waiting,
      added: waiting,
      reported: { kind: 'sign-in' }
    })
    const kept = { same: { kind: 'sign-in' }, reported: { kind: 'sign-in' } }
    expect(badge.result.current.view).toHaveProperty('problems', kept)
    expect(checks).toHaveLength(1)

    // A view opened later checks what the finished check missed; until then the badge keeps its answer.
    const later = renderHook(() => useBotTools(bot, 'check'))
    await waitFor(() => expect(checks).toHaveLength(2))
    expect(badge.result.current.view).toHaveProperty('problems', kept)
    await act(async () => checks[1]!.resolve({ problems: { added: { kind: 'sign-in' } } }))
    expect(later.result.current.view).toHaveProperty('problems', { added: { kind: 'sign-in' } })
    expect(badge.result.current.view).toHaveProperty('problems', { added: { kind: 'sign-in' } })
  }
)

it.each(['before', 'after'])(
  'shows a badge the Connectors check started after an edit when it ends %s the older Tools check',
  async (when) => {
    const bot = { hostId: 'local' as const, id: `connectors-${when}` }
    own = [app('edited')]
    renderHook(() => useBotTools(bot, 'check'))
    const badge = renderHook(() => useBotTools(bot, 'finished'))
    await waitFor(() => expect(checks).toHaveLength(1))
    const finishTools = () => checks[0]!.resolve({ problems: { edited: { kind: 'sign-in' } } })
    if (when === 'after') {
      await act(async () => finishTools())
    }
    await act(async () => {
      own = [app('edited', 'https://moved')]
      emitBotsChangedWindowEvent('local', { botIds: [bot.id], kinds: ['settings'] })
    })
    renderHook(() => useBotTools(bot, 'apps'))
    await waitFor(() => expect(checks).toHaveLength(2))
    await act(async () => checks[1]!.resolve({ problems: { edited: { kind: 'sign-in' } } }))
    if (when === 'before') {
      await act(async () => finishTools())
    }
    expect(badge.result.current.view).toHaveProperty('problems', { edited: { kind: 'sign-in' } })
  }
)
