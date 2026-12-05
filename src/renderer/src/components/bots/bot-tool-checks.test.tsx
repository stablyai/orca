// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotTools } from '../../../../shared/bot-tools'

type Ref = { hostId: string; id: string }
type Call = {
  bot: Ref
  method: string
  params: Record<string, unknown>
  resolve: (value: unknown) => void
}

const host = vi.hoisted(() => {
  const state: {
    calls: Call[]
    changed: ((hostId: string, scope: unknown) => void) | null
  } = { calls: [], changed: null }
  return state
})

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: Ref) => `${bot.hostId}\0${bot.id}`,
  isSameBot: (a: Ref, b: Ref) => a.hostId === b.hostId && a.id === b.id,
  callBotRpc: (bot: Ref, method: string, params: Record<string, unknown>) =>
    new Promise((resolve) => host.calls.push({ bot, method, params, resolve }))
}))
vi.mock('@/lib/bot-catalog', () => {
  const bots = [
    { hostId: 'local', id: 'bot-1', agent: 'codex' },
    { hostId: 'runtime:other', id: 'bot-2', agent: 'codex' }
  ]
  return {
    useBots: () => bots,
    readHostBots: (hostId: string) => bots.filter((bot) => bot.hostId === hostId)
  }
})
vi.mock('@/lib/bots-changed-window-event', () => ({
  onBotsChanged: (listener: (hostId: string, scope: unknown) => void) => {
    host.changed = listener
    return () => {}
  }
}))

const BOT = { hostId: 'local' as const, id: 'bot-1' }
const OTHER = { hostId: 'runtime:other' as const, id: 'bot-2' }
const pending = (method: string, bot: Ref = BOT) =>
  host.calls.filter((call) => call.method === method && call.bot.id === bot.id)
const tools = (own: BotTools['own'], checkBasis?: string): BotTools => ({
  agent: 'codex',
  own,
  inherited: [],
  ...(checkBasis === undefined ? {} : { checkBasis })
})
const linear = { name: 'linear', detail: 'https://mcp.linear.app/mcp', remote: true }
const failed = { linear: { kind: 'failed' as const } }

async function answer(call: Call | undefined, value: unknown): Promise<void> {
  await act(async () => {
    call?.resolve(value)
  })
}

beforeEach(() => {
  host.calls.length = 0
})
afterEach(() => {
  cleanup()
  vi.resetModules()
})

describe('useBotTools', () => {
  it('checks Connectors whose only apps Orca signed in to', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    renderHook(() => useBotTools(BOT, 'apps'))
    const signedIn = {
      name: 'notion',
      detail: 'https://mcp.notion.com/mcp',
      remote: false,
      signIn: { state: 'signed-in' as const, limited: false }
    }
    await answer(pending('bots.tools.list')[0], tools([signedIn]))
    expect(pending('bots.tools.problems').map((call) => call.params)).toEqual([
      { botId: 'bot-1', scope: 'remote', requestId: expect.any(String) }
    ])
  })

  it('checks again after the Codex Arguments change, and again when they change back', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const { result } = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    await answer(pending('bots.tools.problems')[0], { problems: {}, checkBasis: 'a' })
    expect(result.current.view).toMatchObject({ status: 'ready', problems: {} })

    // Another bot setting changed: the same basis keeps the settled check.
    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[1], tools([linear], 'a'))
    expect(pending('bots.tools.problems')).toHaveLength(1)

    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[2], tools([linear], 'b'))
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'b'))
    expect(pending('bots.tools.problems')).toHaveLength(2)

    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'a'))
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'a'))
    expect(pending('bots.tools.problems')).toHaveLength(3)
  })

  it('never shows an answer run under other settings, and checks again in its place', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const { result } = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'b'))
    // The host ran this check under the old Arguments.
    await answer(pending('bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(result.current.view).not.toMatchObject({ problems: failed })
    expect(pending('bots.tools.list')).toHaveLength(2)
    await answer(pending('bots.tools.list')[1], tools([linear], 'b'))
    await answer(pending('bots.tools.problems')[1], { problems: {}, checkBasis: 'b' })
    expect(result.current.view).toMatchObject({ status: 'ready', problems: {} })
  })

  it('drops an old check that answers after the change, once the new one has', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const { result } = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    const old = pending('bots.tools.problems')[0]
    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[1], tools([linear], 'b'))
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'b'))
    await answer(pending('bots.tools.problems')[1], { problems: {}, checkBasis: 'b' })
    // The answers arrive in reverse: the old check last.
    await answer(old, { problems: failed, checkBasis: 'a' })
    expect(result.current.view).toMatchObject({ status: 'ready', problems: {} })
  })

  it('stops showing a shown check once the tools, read again, name other settings', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const { result } = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    await answer(pending('bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(result.current.view).toMatchObject({ status: 'ready', problems: failed })
    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[1], tools([linear], 'b'))
    // While the tools are read again, the check from under A no longer shows.
    expect(pending('bots.tools.list')).toHaveLength(3)
    expect(result.current.view).toMatchObject({
      status: 'ready',
      problems: { linear: { kind: 'unconfirmed' } }
    })
  })

  it.each(['check', 'apps'] as const)(
    'marks every covered healthy tool unconfirmed on a drop, retaining exclusions (%s)',
    async (mode) => {
      const { useBotTools } = await import('./bot-tool-checks')
      const own: BotTools['own'] = [
        linear,
        { name: 'shell', detail: 'npx example-mcp', remote: false },
        { name: 'missing', detail: 'https://missing.example/mcp', remote: false, keyMissing: true },
        {
          name: 'notion',
          detail: 'https://mcp.notion.com/mcp',
          remote: false,
          signIn: { state: 'signed-in', limited: false }
        }
      ]
      const active = renderHook(() => useBotTools(BOT, mode))
      const finished = renderHook(() => useBotTools(BOT, 'finished'))
      const unchecked = renderHook(() => useBotTools(BOT, 'none'))
      await answer(pending('bots.tools.list')[0], tools(own, 'a'))
      await answer(pending('bots.tools.problems')[0], { problems: {}, checkBasis: 'a' })
      expect(active.result.current.view).toMatchObject({ status: 'ready', problems: {} })
      act(() => host.changed?.('local', undefined))
      await answer(pending('bots.tools.list')[1], tools(own, 'b'))
      const expected = {
        linear: { kind: 'unconfirmed' },
        notion: { kind: 'unconfirmed' },
        ...(mode === 'check' ? { shell: { kind: 'unconfirmed' } } : {})
      }
      for (const [view, problems] of [
        [active.result.current.view, expected],
        [finished.result.current.view, expected],
        [unchecked.result.current.view, {}]
      ] as const) {
        expect(view.status).toBe('ready')
        if (view.status === 'ready') {
          expect(view.problems).toEqual(problems)
        }
      }
    }
  )

  it('retains a displayed problem for a tool added after its check started', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const own = [linear, { name: 'added', detail: 'https://added.example/mcp', remote: true }]
    const active = renderHook(() => useBotTools(BOT, 'check'))
    const finished = renderHook(() => useBotTools(BOT, 'finished'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    const problems = { added: { kind: 'failed' as const } }
    await answer(pending('bots.tools.problems')[0], { problems, checkBasis: 'a' })
    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[1], tools(own, 'a'))
    expect(active.result.current.view).toMatchObject({ status: 'ready', tools: { own }, problems })
    expect(finished.result.current.view).toMatchObject({
      status: 'ready',
      tools: { own },
      problems
    })

    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list')[2], tools(own, 'b'))
    for (const { result } of [active, finished]) {
      expect(result.current.view.status).toBe('ready')
      if (result.current.view.status === 'ready') {
        expect(result.current.view.problems).toEqual({
          linear: { kind: 'unconfirmed' },
          added: { kind: 'unconfirmed' }
        })
      }
    }
  })

  it('invalidates a shown and then pending check on Arguments notices without a manual refresh', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const { result } = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    await answer(pending('bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(result.current.view).toMatchObject({ status: 'ready', problems: failed })

    act(() => host.changed?.('local', { kinds: ['settings'] }))
    await answer(pending('bots.tools.list')[1], tools([linear], 'b'))
    expect(result.current.view).toMatchObject({
      status: 'ready',
      problems: { linear: { kind: 'unconfirmed' } }
    })
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'b'))
    expect(pending('bots.tools.problems')).toHaveLength(2)
    const checkB = pending('bots.tools.problems').at(-1)
    expect(checkB).toBeDefined()

    act(() => host.changed?.('local', { kinds: ['settings'] }))
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'a'))
    await answer(checkB, { problems: failed, checkBasis: 'b' })
    expect(result.current.view.status).toBe('ready')
    if (result.current.view.status === 'ready') {
      expect(result.current.view.problems).toEqual({ linear: { kind: 'unconfirmed' } })
    }
  })

  it('leaves another host’s check under way alone', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    renderHook(() => useBotTools(BOT, 'check'))
    renderHook(() => useBotTools(OTHER, 'check'))
    await answer(pending('bots.tools.list', BOT)[0], tools([linear], 'a'))
    await answer(pending('bots.tools.list', OTHER)[0], tools([linear], 'z'))
    expect(pending('bots.tools.problems', OTHER)).toHaveLength(1)

    act(() => host.changed?.('local', undefined))
    await answer(pending('bots.tools.list', BOT)[1], tools([linear], 'b'))
    await answer(pending('bots.tools.list', BOT).at(-1), tools([linear], 'b'))
    expect(pending('bots.tools.problems', BOT)).toHaveLength(2)
    expect(pending('bots.tools.list', OTHER)).toHaveLength(1)
    expect(pending('bots.tools.problems', OTHER)).toHaveLength(1)
    expect(pending('bots.tools.cancelProblems', OTHER)).toEqual([])
  })

  it('never shows or checks a cached read whose tools, read again on a revisit, name other settings', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const first = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    await answer(pending('bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(first.result.current.view).toMatchObject({ problems: failed })
    first.unmount()
    // A settings notice while nothing shows the bot keeps its finished check, marked stale.
    act(() => host.changed?.('local', undefined))

    const again = renderHook(() => useBotTools(BOT, 'check'))
    // The revisit reads the tools again; they name other Arguments.
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'b'))
    expect(again.result.current.view).not.toMatchObject({ problems: failed })
    // The dropped read started no check; only the fresh read does.
    expect(pending('bots.tools.problems')).toHaveLength(1)
    await answer(pending('bots.tools.list').at(-1), tools([linear], 'b'))
    expect(pending('bots.tools.problems')).toHaveLength(2)
    await answer(pending('bots.tools.problems')[1], { problems: {}, checkBasis: 'b' })
    expect(again.result.current.view).toMatchObject({ status: 'ready', problems: {} })
  })

  it('cancels only its own request when it lets go of a check', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const shown = renderHook(() => useBotTools(BOT, 'check'))
    await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
    const [started] = pending('bots.tools.problems')
    shown.unmount()
    expect(pending('bots.tools.cancelProblems').map((call) => call.params)).toEqual([
      { botId: 'bot-1', requestId: started?.params.requestId }
    ])
    expect(started?.params.requestId).toEqual(expect.any(String))
  })

  it('stops a check its last reader lets go of, while another scope’s reader keeps its own', async () => {
    const { useBotTools } = await import('./bot-tool-checks')
    const signedIn = {
      name: 'notion',
      detail: 'https://mcp.notion.com/mcp',
      remote: false,
      signIn: { state: 'signed-in' as const, limited: false }
    }
    const all = renderHook(() => useBotTools(BOT, 'check'))
    renderHook(() => useBotTools(BOT, 'apps'))
    await answer(pending('bots.tools.list')[0], tools([linear, signedIn], 'a'))
    const byScope = (scope: string) =>
      pending('bots.tools.problems').find((call) => call.params.scope === scope)
    all.unmount()
    expect(pending('bots.tools.cancelProblems').map((call) => call.params.requestId)).toEqual([
      byScope('all')?.params.requestId
    ])
  })

  it.each(['completes', 'fails'])(
    'shows nothing from a check of an evicted read that %s late',
    async (settles) => {
      const { useBotTools } = await import('./bot-tool-checks')
      const { result } = renderHook(() => useBotTools(BOT, 'check'))
      await answer(pending('bots.tools.list')[0], tools([linear], 'a'))
      const held = pending('bots.tools.problems')[0]
      // The tools, read again, name other Arguments: this read goes.
      act(() => host.changed?.('local', undefined))
      await answer(pending('bots.tools.list')[1], tools([linear], 'b'))
      await act(async () => {
        if (settles === 'completes') {
          held?.resolve({ problems: failed })
        } else {
          held?.resolve(Promise.reject(new Error('gone')))
        }
      })
      expect(result.current.view).not.toMatchObject({ problems: failed })
      expect(result.current.view).not.toMatchObject({
        problems: { linear: { kind: 'unconfirmed', detail: expect.any(String) } }
      })
    }
  )
})
