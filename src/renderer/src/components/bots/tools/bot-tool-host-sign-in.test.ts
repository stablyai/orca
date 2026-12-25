// @vitest-environment happy-dom
import { renderHook, act, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import type { BotToolSignInStatus } from '../../../../../shared/bot-tool-sign-in'
import { BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { connectBotTool, resetBotToolSignInsForTest } from './bot-tools-client'
import { NativeChatToolAddedCard } from '../../native-chat/NativeChatToolAddedCard'
import { useBotTools } from './bot-tool-checks'
import { changed } from './bot-tools-revision'
import { holdHostSignIn } from './bot-tool-host-sign-in'
import { botToolSignInBrowserChoices, useBotToolSignInAction } from './bot-tool-sign-in-action'
import { hostAttempts, started, startedKey } from './bot-tool-sign-in-state'

const { rpc, readStatus, openConnectorPageIn, openUrl } = vi.hoisted(() => ({
  rpc: vi.fn(),
  readStatus: vi.fn(),
  openConnectorPageIn: vi.fn(),
  openUrl: vi.fn()
}))

vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHosts>()
  return { ...actual, callBotRpc: rpc }
})
vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => [],
  readHostBots: () => [],
  useCardBot: () => ({ bot: null, ref: localBot })
}))
vi.mock('@/lib/bot-host-status', () => ({ readBotHostStatus: readStatus }))
vi.mock('@/lib/connector-page-browser-open', () => ({ openConnectorPageIn }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback,
  useIntlLocale: () => 'en-US'
}))

const localBot = { id: 'bot-local', hostId: 'local' } as const
const remoteBot = { id: 'bot-remote', hostId: 'runtime:server' } as const
const url = 'https://mcp.example.test/authorize?state=1'

function waitingView(flowId = 'flow-1') {
  return {
    flowId,
    revision: 1,
    expiresAt: Date.now() + 300_000,
    state: 'waiting' as const,
    authorizationUrl: url,
    redirectUri: 'http://127.0.0.1:41234/orca/app-callback'
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  resetBotToolSignInsForTest()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { shell: { openUrl } }
  })
  readStatus.mockResolvedValue({
    machineName: 'server',
    capabilities: [BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY]
  })
  openConnectorPageIn.mockResolvedValue(true)
  rpc.mockImplementation(async (_bot, method) => {
    switch (method) {
      case 'bots.tools.signIn.start':
        return waitingView()
      case 'bots.tools.signIn.wait':
        return new Promise(() => {})
      case 'bots.tools.signIn.cancel':
        return { ...waitingView(), state: 'failed', code: 'cancelled' }
      default:
        throw new Error(`unexpected rpc: ${String(method)}`)
    }
  })
})

afterEach(() => {
  resetBotToolSignInsForTest()
  vi.useRealTimers()
})

it('uses paste mode for remote regular sign-in and cancels when the last paste surface leaves', async () => {
  const key = startedKey(remoteBot, 'vercel')
  const release = holdHostSignIn(key)

  await connectBotTool(remoteBot, 'vercel', true, 'regular')

  expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.start', {
    botId: remoteBot.id,
    name: 'vercel',
    mode: 'paste'
  })
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    'regular',
    remoteBot,
    url,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )
  expect(hostAttempts.get(key)?.paste).toBe(true)

  release()
  await vi.runAllTimersAsync()

  expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.cancel', { flowId: 'flow-1' })
  expect(hostAttempts.has(key)).toBe(false)
})

it('uses routed mode for local sign-in and keeps it running when the last holder leaves', async () => {
  const key = startedKey(localBot, 'vercel')
  const release = holdHostSignIn(key)

  await connectBotTool(localBot, 'vercel', true, 'local')

  expect(rpc).toHaveBeenCalledWith(localBot, 'bots.tools.signIn.start', {
    botId: localBot.id,
    name: 'vercel',
    mode: 'routed'
  })
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    'local',
    localBot,
    url,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )
  expect(hostAttempts.get(key)?.paste).toBe(false)

  release()
  await vi.runAllTimersAsync()

  expect(rpc).not.toHaveBeenCalledWith(localBot, 'bots.tools.signIn.cancel', expect.anything())
  expect(hostAttempts.has(key)).toBe(true)
  expect(started.has(key)).toBe(true)
})

it('keeps a routed sign-in alive when Settings unmounts while the Orca browser is opening', async () => {
  const key = startedKey(remoteBot, 'vercel')
  const release = holdHostSignIn(key)
  const deferred = Promise.withResolvers<boolean>()
  openConnectorPageIn.mockReturnValueOnce(deferred.promise)

  const connecting = connectBotTool(remoteBot, 'vercel', true, 'paired')
  await Promise.resolve()
  await Promise.resolve()

  // Simulates Settings unmounting as openConnectorPageIn reveals the workspace browser tab.
  release()
  await vi.advanceTimersByTimeAsync(0)

  deferred.resolve(true)
  await connecting

  expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.start', {
    botId: remoteBot.id,
    name: 'vercel',
    mode: 'routed'
  })
  expect(rpc).not.toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.cancel', expect.anything())
  expect(hostAttempts.has(key)).toBe(true)
})

it('cancels on the host when opening the chosen browser fails', async () => {
  const key = startedKey(localBot, 'vercel')
  openConnectorPageIn.mockResolvedValueOnce(false)

  const result = await connectBotTool(localBot, 'vercel', true, 'local')

  expect(result).toBeNull()
  expect(rpc).toHaveBeenCalledWith(localBot, 'bots.tools.signIn.cancel', { flowId: 'flow-1' })
  expect(hostAttempts.has(key)).toBe(false)
  expect(started.has(key)).toBe(false)
})

it('opens agent-CLI sign-in URLs through openConnectorPageIn with the chosen browser', async () => {
  rpc.mockResolvedValueOnce({ authorizationUrl: url })

  const result = await connectBotTool(localBot, 'vercel', false, 'local')

  expect(result).toBe(url)
  expect(rpc).toHaveBeenCalledWith(localBot, 'bots.tools.connect', {
    botId: localBot.id,
    name: 'vercel'
  })
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    'local',
    localBot,
    url,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )
})

it('defaults paired-host desktop owned sign-in to regular browser matching choices[0]', async () => {
  const choices = botToolSignInBrowserChoices(remoteBot.hostId, {
    owned: true,
    pairedWebClient: false
  })
  expect(choices).toEqual(['regular', 'paired'])

  await connectBotTool(remoteBot, 'posthog', true)

  expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.start', {
    botId: remoteBot.id,
    name: 'posthog',
    mode: 'paste'
  })
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    choices![0],
    remoteBot,
    url,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )
})

it('agrees on browser choices across local, paired desktop, paired web, and CLI-held tools', () => {
  expect(botToolSignInBrowserChoices('local', { owned: true, pairedWebClient: false })).toEqual([
    'regular',
    'local'
  ])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: true, pairedWebClient: false })
  ).toEqual(['regular', 'paired'])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: true, pairedWebClient: true })
  ).toEqual(['regular'])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: false, pairedWebClient: false })
  ).toEqual(['regular', 'paired'])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: false, pairedWebClient: true })
  ).toEqual(['paired'])
})

it('returns browser choices on waiting face and routes openAgain(destination)', async () => {
  const tool = {
    name: 'posthog',
    transport: 'http' as const,
    detail: 'https://mcp.posthog.com/mcp',
    remote: true,
    signIn: { state: 'signed-out' as const }
  }
  await connectBotTool(localBot, 'posthog', true, 'regular')
  openConnectorPageIn.mockClear()
  rpc.mockClear()

  const { result } = renderHook(() => useBotToolSignInAction(localBot, tool, undefined))

  expect(result.current.face).toBe('waiting')
  expect(result.current.action?.choices).toEqual(['regular', 'local'])

  // Picking regular while already waiting in regular reopens the existing page without restarting.
  act(() => result.current.action?.run('regular'))
  expect(openUrl).toHaveBeenCalledWith(url)
  expect(rpc).not.toHaveBeenCalled()

  // Picking local restarts the owned sign-in in Orca's browser.
  act(() => result.current.action?.run('local'))
  await vi.waitFor(() => {
    expect(openConnectorPageIn).toHaveBeenCalledWith(
      'local',
      localBot,
      url,
      expect.any(AbortSignal),
      expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
    )
  })
})

it('restarts a waiting paired Orca sign-in in the regular browser when chosen from the row', async () => {
  const tool = {
    name: 'posthog',
    transport: 'http' as const,
    detail: 'https://mcp.posthog.com/mcp',
    remote: true,
    signIn: { state: 'signed-out' as const }
  }
  await connectBotTool(remoteBot, 'posthog', true, 'paired')
  openConnectorPageIn.mockClear()
  rpc.mockClear()

  const { result } = renderHook(() => useBotToolSignInAction(remoteBot, tool, undefined))

  expect(result.current.face).toBe('waiting')
  expect(result.current.action?.choices).toEqual(['regular', 'paired'])

  act(() => result.current.action?.run('regular'))
  await vi.waitFor(() => {
    expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.start', {
      botId: remoteBot.id,
      name: 'posthog',
      mode: 'paste'
    })
    expect(openConnectorPageIn).toHaveBeenCalledWith(
      'regular',
      remoteBot,
      url,
      expect.any(AbortSignal),
      expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
    )
  })
})

it('keeps the browser picker on a waiting desktop row during paste-back fallback', async () => {
  const tool = {
    name: 'posthog',
    transport: 'http' as const,
    detail: 'https://mcp.posthog.com/mcp',
    remote: true,
    signIn: { state: 'signed-out' as const }
  }
  // No oauthLoopback on window.api forces paste-back fallback on paired desktop.
  await connectBotTool(remoteBot, 'posthog', true, 'regular')
  const { result } = renderHook(() => useBotToolSignInAction(remoteBot, tool, undefined))

  expect(result.current.face).toBe('waiting')
  expect(result.current.pasteBack).toBe(true)
  expect(result.current.action?.choices).toEqual(['regular', 'paired'])
})

it('omits browser choices on Windows only for local Claude agent-CLI tools', () => {
  expect(
    botToolSignInBrowserChoices('local', { owned: false, agent: 'claude', windowsDesktop: true })
  ).toBeUndefined()
  expect(
    botToolSignInBrowserChoices('local', { owned: false, agent: undefined, windowsDesktop: true })
  ).toBeUndefined()
  expect(
    botToolSignInBrowserChoices('local', { owned: true, agent: 'claude', windowsDesktop: true })
  ).toEqual(['regular', 'local'])
  expect(
    botToolSignInBrowserChoices('local', { owned: false, agent: 'codex', windowsDesktop: true })
  ).toEqual(['regular', 'local'])
  expect(
    botToolSignInBrowserChoices('local', { owned: false, agent: 'claude', windowsDesktop: false })
  ).toEqual(['regular', 'local'])
})

it('relays remote agent-CLI tool OAuth callbacks through desktop oauthLoopback to bots.tools.finishSignIn', async () => {
  const cliAuthUrl =
    'https://mcp.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2Fcallback&state=cli-state'
  const callbackUrl = 'http://127.0.0.1:43210/callback?code=cli-code&state=cli-state'
  const waitResult = Promise.withResolvers<unknown>()
  const oauthLoopback = {
    open: vi.fn().mockResolvedValue({ listenerId: 'L-cli', port: 43210 }),
    arm: vi.fn().mockResolvedValue(true),
    wait: vi.fn().mockReturnValue(waitResult.promise),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { shell: { openUrl }, oauthLoopback }
  })
  rpc.mockImplementation(async (_bot, method) => {
    switch (method) {
      case 'bots.tools.connect':
        return { authorizationUrl: cliAuthUrl }
      case 'bots.tools.finishSignIn':
        return { finished: 'vercel' }
      case 'bots.tools.signInStatus':
        return { status: 'pending' }
      default:
        throw new Error(`unexpected rpc: ${String(method)}`)
    }
  })

  const tool = {
    name: 'vercel',
    transport: 'http' as const,
    detail: 'https://mcp.vercel.com',
    remote: true
  }
  const { result } = renderHook(() => useBotToolSignInAction(remoteBot, tool, { kind: 'sign-in' }))

  await act(async () => {
    await connectBotTool(remoteBot, 'vercel', false)
  })

  expect(oauthLoopback.open).toHaveBeenCalledWith(
    expect.objectContaining({
      host: '127.0.0.1',
      port: 43210,
      path: '/callback',
      expectedState: 'cli-state',
      requireState: true
    })
  )
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    'regular',
    remoteBot,
    cliAuthUrl,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )
  expect(result.current.pasteBack).toBe(false)

  await act(async () => {
    waitResult.resolve({ status: 'received', query: '?code=cli-code&state=cli-state', callbackUrl })
    await Promise.resolve()
  })

  await vi.waitFor(() => {
    expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.finishSignIn', {
      botId: remoteBot.id,
      name: 'vercel',
      address: callbackUrl
    })
    expect(oauthLoopback.finish).toHaveBeenCalledWith({
      listenerId: 'L-cli',
      outcome: { ok: true }
    })
  })
})

it('does not open desktop oauthLoopback for local agent-CLI tool sign-in', async () => {
  const cliAuthUrl =
    'https://mcp.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A43211%2Fcallback&state=local-state'
  const oauthLoopback = {
    open: vi.fn(),
    arm: vi.fn(),
    wait: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn()
  }
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { shell: { openUrl }, oauthLoopback }
  })
  rpc.mockResolvedValueOnce({ authorizationUrl: cliAuthUrl })

  expect(await connectBotTool(localBot, 'vercel', false, 'regular')).toBe(cliAuthUrl)
  expect(oauthLoopback.open).not.toHaveBeenCalled()
})

it('cancels a stale remote agent-CLI loopback instead of replacing a newer start catcher', async () => {
  const urlA =
    'https://mcp.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A43212%2Fcallback&state=state-a'
  const urlB =
    'https://mcp.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A43213%2Fcallback&state=state-b'
  const callbackB = 'http://127.0.0.1:43213/callback?code=code-b&state=state-b'
  const openA = Promise.withResolvers<{ listenerId: string; port: number }>()
  const waitB = Promise.withResolvers<unknown>()
  const oauthLoopback = {
    open: vi.fn().mockImplementation((req: { port: number }) => {
      if (req.port === 43212) {
        return openA.promise
      }
      return Promise.resolve({ listenerId: 'L-b', port: 43213 })
    }),
    arm: vi.fn(),
    wait: vi.fn().mockImplementation((req: { listenerId: string }) => {
      if (req.listenerId === 'L-b') {
        return waitB.promise
      }
      return new Promise(() => {})
    }),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { shell: { openUrl }, oauthLoopback }
  })
  rpc.mockImplementation(async (_bot, method) => {
    if (method === 'bots.tools.connect') {
      return rpc.mock.calls.length === 1 ? { authorizationUrl: urlA } : { authorizationUrl: urlB }
    }
    return {}
  })

  const startA = connectBotTool(remoteBot, 'vercel', false, 'regular')
  await vi.waitFor(() => expect(oauthLoopback.open).toHaveBeenCalledTimes(1))

  const startB = connectBotTool(remoteBot, 'vercel', false, 'regular')
  expect(await startB).toBe(urlB)

  openA.resolve({ listenerId: 'L-a', port: 43212 })
  expect(await startA).toBeNull()

  expect(oauthLoopback.cancel).toHaveBeenCalledWith({ listenerId: 'L-a' })
  expect(oauthLoopback.cancel).not.toHaveBeenCalledWith({ listenerId: 'L-b' })
  expect(openConnectorPageIn).toHaveBeenCalledTimes(1)
  expect(openConnectorPageIn).toHaveBeenCalledWith(
    'regular',
    remoteBot,
    urlB,
    expect.any(AbortSignal),
    expect.objectContaining({ onOpenedInOrca: expect.any(Function) })
  )

  waitB.resolve({ status: 'received', query: '?code=code-b&state=state-b', callbackUrl: callbackB })
  await vi.waitFor(() => {
    expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.finishSignIn', {
      botId: remoteBot.id,
      name: 'vercel',
      address: callbackB
    })
  })
})

it('stays on finishing until the current list shows the sign-in, whatever a replaced read answers', async () => {
  const listed = (signIn: BotToolSignInStatus) => ({
    own: [{ name: 'notes', detail: 'https://notes.example', remote: true, signIn }]
  })
  const lists: PromiseWithResolvers<ReturnType<typeof listed>>[] = []
  const ended = Promise.withResolvers<unknown>()
  rpc.mockImplementation((_bot, method) => {
    if (method === 'bots.tools.list') {
      const list = Promise.withResolvers<ReturnType<typeof listed>>()
      lists.push(list)
      return list.promise
    }
    return method === 'bots.tools.signIn.wait' ? ended.promise : Promise.resolve(waitingView())
  })
  const faces: unknown[] = []
  const [placeholder] = listed({ state: 'signed-out' }).own
  const row = renderHook(() => {
    const { view } = useBotTools(localBot, 'none')
    const tool = view.status === 'ready' ? view.tools.own[0]! : placeholder!
    faces.push(useBotToolSignInAction(localBot, tool, undefined).face)
  })
  await act(async () => lists.at(-1)!.resolve(listed({ state: 'signed-out' })))
  expect(faces.at(-1)).toBe('needs-sign-in')
  await act(async () => void (await connectBotTool(localBot, 'notes', true, 'regular')))
  await act(async () => lists.at(-1)!.resolve(listed({ state: 'signed-out' })))
  expect(faces.at(-1)).toBe('waiting')

  faces.length = 0
  await act(async () => ended.resolve({ ...waitingView(), state: 'done' }))
  expect(new Set(faces)).toEqual(new Set(['finishing']))
  const replaced = lists.at(-1)!
  act(() => changed())
  expect(lists.at(-1)).not.toBe(replaced)
  await act(async () => replaced.resolve(listed({ state: 'signed-out' })))
  row.rerender()
  expect(new Set(faces)).toEqual(new Set(['finishing']))

  await act(async () => lists.at(-1)!.resolve(listed({ state: 'signed-in', limited: false })))
  expect(faces.at(-1)).toBe('signed-in')
  expect(faces).not.toContain('needs-sign-in')
})

it('stops finishing in the chat card when the list can’t be read after the sign-in', async () => {
  const tool = { name: 'notes', detail: 'https://notes.example', remote: true }
  const added = {
    addedAt: 1,
    botId: localBot.id,
    tool: { ...tool, signIn: { state: 'signed-out' as const } }
  }
  const ended = Promise.withResolvers<unknown>()
  let read = Promise.withResolvers<never>()
  rpc.mockImplementation((_bot, method) =>
    method === 'bots.tools.list'
      ? read.promise
      : method === 'bots.tools.signIn.wait'
        ? ended.promise
        : Promise.resolve(waitingView())
  )
  const card = render(createElement(NativeChatToolAddedCard, { added, timestamp: null })).container
  await act(async () => void (await connectBotTool(localBot, 'notes', true, 'regular')))
  await act(async () => read.reject(new Error('offline')))
  read = Promise.withResolvers<never>()
  await act(async () => ended.resolve({ ...waitingView(), state: 'done' }))
  expect(card.textContent).toContain('Finishing')
  await act(async () => read.reject(new Error('offline')))
  expect(card.textContent).not.toContain('Finishing')
})
