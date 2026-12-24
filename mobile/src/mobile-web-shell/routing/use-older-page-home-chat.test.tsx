import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { createBridgeHost } from '../host-bridge/bridge-host'
import { bridgeId, clientFrame, createFakeRpcClient } from '../test-support/bridge-host-test-fakes'
import { useOlderPageHomeChat } from './use-older-page-home-chat'

const STATUS = { protocolVersion: 1, minCompatibleMobileVersion: 1, capabilities: [] }
type Reply = { ok: boolean; result?: unknown; error?: { code: string; message: string } }
const host = vi.hoisted((): { answer: ((reply: Reply) => void)[]; client: unknown } => {
  const answer: ((reply: Reply) => void)[] = []
  return {
    answer,
    client: {
      // Gives up as the real client does: after the caller's budget, else its own 30 s.
      sendRequest: (_method: string, _params: unknown, options?: { timeoutMs?: number }) =>
        new Promise<Reply>((resolve, reject) => {
          answer.push(resolve)
          setTimeout(() => reject(new Error('timed out')), options?.timeoutMs ?? 30_000)
        })
    }
  }
})
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: host.client })
}))
vi.mock('../../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async () => null,
  writePairingKeychainItem: async () => {},
  deletePairingKeychainItem: async () => {}
}))
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))

const query = {
  name: 'Bot',
  standalone: '1',
  paneIntent: 'tap-1',
  paneKey: chatPaneKey('old-home'),
  homeChat: 'bot-1/old-home'
}
const session = '/h/host-1/session/folder-1'
const inOwnScreen: BridgeInitRoute = { pathname: session, params: query }
const inHostDocument: BridgeInitRoute = {
  pathname: '/h/host-1',
  params: { open: `${session}?${new URLSearchParams(query).toString()}` }
}

let renderer: ReactTestRenderer | undefined
let page: ReturnType<typeof useOlderPageHomeChat>
let cleared: Record<string, string>

function Shell(props: { route: BridgeInitRoute; pageVersion: number | null }): null {
  page = useOlderPageHomeChat({
    ...props,
    hostId: 'host-1',
    hostStatus: STATUS,
    onRouteParamClear: (param, value) => {
      cleared[param] = value
    }
  })
  return null
}

const load = (route: BridgeInitRoute, pageVersion: number | null) =>
  act(async () => {
    const element = createElement(Shell, { route, pageVersion })
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })

const answer = (reply: Reply) => act(async () => host.answer.at(-1)!(reply))

/** The session params the page is handed, whichever way it opens the session. */
function handed(): Record<string, string> {
  const { open, ...own } = page.route.params ?? {}
  return open ? Object.fromEntries(new URLSearchParams(open.split('?')[1])) : own
}

beforeEach(() => {
  host.answer.length = 0
  cleared = {}
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

it.each([
  ['its own screen', inOwnScreen],
  ['the host document', inHostDocument]
])('never hands a page that cannot hold sends an unconfirmed chat in %s', async (_name, route) => {
  // The tap happens before anyone knows which page loads; then an older one does.
  await load(route, null)
  await load(route, 8)
  expect(page.held).toBe(true)
  expect(JSON.stringify(page.route)).not.toContain('old-home')

  await answer({ ok: true, result: { sessionId: 'new-home' } })
  expect(page.held).toBe(false)
  expect(handed()).toEqual({
    name: 'Bot',
    standalone: '1',
    paneIntent: 'tap-1',
    paneKey: chatPaneKey('new-home')
  })
})

it('names no chat when the host cannot confirm one', async () => {
  await load(inOwnScreen, 8)
  await answer({ ok: false, error: { code: 'bots_disabled', message: 'off' } })
  expect(page.held).toBe(false)
  expect(JSON.stringify(page.route)).not.toContain('old-home')
})

it('ends the tap it was asked for once the page took the confirmed chat', async () => {
  await load(inOwnScreen, 8)
  await answer({ ok: true, result: { sessionId: 'new-home' } })
  page.onRouteParamClear('paneKey', chatPaneKey('new-home'))
  expect(cleared).toEqual({ paneKey: chatPaneKey('old-home'), homeChat: 'bot-1/old-home' })
})

it('leaves the request to a page that holds sends itself', async () => {
  await load(inHostDocument, 9)
  expect(page.held).toBe(false)
  expect(page.route).toBe(inHostDocument)
})

it.each([
  ['is refused when another chat is confirmed', { sessionId: 'new-home' }, []],
  ['is refused when none is', null, []],
  ['is refused when a newer request takes over first', 'newer request', []],
  ['goes out when its own chat is confirmed', { sessionId: 'old-home' }, ['agentSession.send']]
])('what an older page sent while held %s', async (_name, result, delivered) => {
  await load(inOwnScreen, 8)
  const client = createFakeRpcClient()
  const noop = () => undefined
  const posted: string[] = []
  const bridge = createBridgeHost({
    client,
    post: async (json) => void posted.push(json),
    buildId: 'build-1',
    sessionId: 'session-1',
    route: page.route,
    pageRoutes: ['/h/[hostId]/session/[worktreeId]'],
    routeGrants: [],
    readHostStatus: () => page.hostStatus,
    // A shared agent's frames don't wait for the computer's verdict, but still wait for the check.
    bypassesVerdict: () => true,
    sessionEstablished: false,
    host: { id: 'host-1', name: 'Host 1', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
    readClientIdentity: () => null,
    readStorage: () => ({ storage: {}, storageOversize: [] }),
    onStorageWrite: noop,
    onNavigate: noop,
    serveNativeVerb: () => Promise.reject(new Error('unused')),
    onExternalLink: noop,
    onHaptic: noop,
    onNavigateBack: () => 'popped',
    onPageFault: noop,
    onPageReady: noop,
    onPagePainted: noop,
    onPageBackClaim: noop,
    onPageLocation: noop,
    onRouteParamClear: noop,
    onRouteRefused: noop
  })
  // The bridge hook tells it of each change of the check, as here.
  bridge.checkHomeChat(page.check)
  bridge.receive(clientFrame({ type: 'ready' }))
  bridge.receive(
    clientFrame({
      type: 'request',
      id: bridgeId(1),
      method: 'agentSession.send',
      params: { envelope: { sessionId: 'old-home' } }
    })
  )
  expect(client.requests).toEqual([])
  // The page is told it isn't connected, so its composer and offline queue wait too.
  expect(JSON.parse(posted[0]!).connection.state).toBe('handshaking')

  await answer(
    result ? { ok: true, result } : { ok: false, error: { code: 'bots_disabled', message: 'off' } }
  )
  bridge.checkHomeChat(page.check)
  bridge.publishHostStatus()
  expect(client.requests.map((request) => request.method)).toEqual(delivered)
  // A definite failure, so the page puts the text back instead of treating it as maybe sent.
  const errors = posted.map((json) => JSON.parse(json)).filter((frame) => frame.type === 'error')
  expect(errors.map((frame) => [frame.id, frame.error.isRpcDeliveryUnknown])).toEqual(
    delivered.length ? [] : [[bridgeId(1), false]]
  )
  bridge.dispose()
})

it('waits for a slow host as long as the tap did before', async () => {
  vi.useFakeTimers()
  await load(inOwnScreen, 8)
  await act(async () => {
    vi.advanceTimersByTime(20_000)
  })
  expect(page.held).toBe(true)
  await answer({ ok: true, result: { sessionId: 'new-home' } })
  expect(handed().paneKey).toBe(chatPaneKey('new-home'))
})
