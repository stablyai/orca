// @vitest-environment happy-dom
import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { connectBotTool, resetBotToolSignInsForTest } from './bot-tools-client'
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
vi.mock('@/lib/bot-host-status', () => ({ readBotHostStatus: readStatus }))
vi.mock('@/lib/connector-page-browser-open', () => ({ openConnectorPageIn }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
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

it('defaults paired-host desktop owned sign-in to paired browser matching choices[0]', async () => {
  const choices = botToolSignInBrowserChoices(remoteBot.hostId, {
    owned: true,
    pairedWebClient: false
  })
  expect(choices).toEqual(['paired', 'regular'])

  await connectBotTool(remoteBot, 'posthog', true)

  expect(rpc).toHaveBeenCalledWith(remoteBot, 'bots.tools.signIn.start', {
    botId: remoteBot.id,
    name: 'posthog',
    mode: 'routed'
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
  ).toEqual(['paired', 'regular'])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: true, pairedWebClient: true })
  ).toEqual(['regular'])
  expect(
    botToolSignInBrowserChoices(remoteBot.hostId, { owned: false, pairedWebClient: false })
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
  expect(result.current.action?.choices).toEqual(['paired', 'regular'])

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
  expect(result.current.action?.choices).toEqual(['paired', 'regular'])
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
