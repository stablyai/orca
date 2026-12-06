import { useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../bridge/bridge-rpc-client'
import { createLane } from '../bridge/test-support/bridge-port-lane'
import { MOBILE_WEB_SHELL_GRANTS } from '../routing/page-route-policy'
import { createFakeRpcClient } from '../test-support/bridge-host-test-fakes'
import { sendHostStatusRead } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  useMobileWebShellBridge,
  type MobileWebShellBridgeArgs
} from './use-mobile-web-shell-bridge'

const { useHostClient, sharedCall } = vi.hoisted(() => ({
  useHostClient: vi.fn(),
  sharedCall: vi.fn()
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({ useHostClient }))
vi.mock('../../bots/shared-agents/phone-shared-agents', () => ({
  phoneSharedAgents: () => ({
    ready: async () => {},
    loaded: () => true,
    syncComputer: async () => {},
    find: () => ({ id: 'different-fixture-installation' }),
    call: sharedCall
  })
}))
vi.mock('./use-page-app-presence', () => ({ usePageAppPresence: () => {} }))

const facts = { runtimeId: 'fake-runtime', hostDescriptor: { installationId: 'fake-first-hop' } }
const noop = () => {}

function routeClient(holdJira = false) {
  const fake = createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 })
  let held: AbortSignal | undefined
  const landed: string[] = []
  const client: RpcClient = {
    ...fake,
    async sendRequest(method, _params, options) {
      if (method === 'status.get') {
        return { id: 'fake-probe', ok: true, result: facts }
      }
      if (holdJira && method === 'jira.connect') {
        held = options?.signal
        return new Promise<RpcResponse>((_resolve, reject) => {
          held?.addEventListener('abort', () => reject(held?.reason), { once: true })
        })
      }
      options?.beforeSend?.()
      landed.push(method)
      return { id: 'fake-response', ok: true, result: { ok: true } }
    }
  }
  return { client, landed, held: () => held }
}

it('retires held Jira sends on a same-document rebuild and preserves the ordinary verdict queue', async () => {
  const first = routeClient(true)
  const replacement = routeClient()
  await sendHostStatusRead(first.client)
  await sendHostStatusRead(replacement.client)
  let mounted: ReturnType<typeof useMobileWebShellBridge>
  let tree: ReactTestRenderer | undefined
  let toPage: ((json: string) => void) | undefined
  const display = createLane((json) => toPage?.(json))
  const input = createLane((json) => mounted.onBridgeMessage({ nativeEvent: { json } }))
  const view = {
    postBridgeMessage: async (json: string) => {
      display.push(json)
    }
  }
  const args: MobileWebShellBridgeArgs = {
    hostId: 'fake-host',
    sessionEstablished: true,
    session: {
      kind: 'ready',
      generationDirectory: '/fake',
      sessionId: 'fake-session',
      buildId: 'fake-build',
      totalBytes: 0,
      elapsedMs: 0,
      compat: {
        schemaVersion: 1,
        runtimeProtocolVersion: 1,
        minCompatibleRuntimeProtocolVersion: 1
      }
    },
    route: { pathname: '/h/fake-host/tasks' },
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboardInset: 0,
    foldDivision: null,
    terminalKeyRail: [],
    colorScheme: 'dark',
    uiLocale: 'en',
    pageRoutes: ['/h/[hostId]/tasks'],
    pageRouteGrants: [],
    routeGrants: MOBILE_WEB_SHELL_GRANTS,
    snapshot: {
      host: { id: 'fake-host', endpoint: 'ws://fixture.invalid', name: 'Fixture', lastConnected: 0 }
    },
    onNavigate: noop,
    onExternalLink: noop,
    onHaptic: noop,
    serveNativeVerb: async () => ({}),
    onNavigateBack: () => 'popped',
    readStorage: () => ({ storage: {}, storageOversize: [] }),
    onStorageWrite: noop,
    onPageFault: noop,
    onPageReady: noop,
    onPagePainted: noop,
    onPageBackClaim: noop,
    onPageLocation: noop,
    onPageSwapSafe: noop,
    onTerminalKeyRailClaim: noop,
    onRouteParamClear: noop,
    onRouteRefused: noop,
    onBinaryFramesDropped: noop
  }
  function Probe(props: MobileWebShellBridgeArgs) {
    mounted = useMobileWebShellBridge(props)
    const setView = mounted.viewRef
    useLayoutEffect(() => {
      setView(view)
      return () => setView(null)
    }, [setView])
    return null
  }
  async function render(client: RpcClient, hostStatus: MobileWebShellBridgeArgs['hostStatus']) {
    useHostClient.mockReturnValue({ client, clientId: 'fake-device', state: 'connected' })
    await act(async () => {
      const element = <Probe {...args} hostStatus={hostStatus} />
      if (tree) {
        tree.update(element)
      } else {
        tree = create(element)
      }
    })
  }
  const flush = async () => {
    for (let turn = 0; turn < 24; turn++) {
      await Promise.resolve()
    }
  }
  await render(first.client, facts)
  const page = createBridgeRpcClient({
    send: input.push,
    onMessage: (handler) => {
      toPage = handler
      return () => {
        toPage = undefined
      }
    }
  })
  try {
    await flush()
    const stamp = page.getShellSession()?.jiraSetupStamp
    expect(stamp).toEqual(expect.any(String))
    const send = (jiraSetupStamp: string | undefined) =>
      page.sendRequest(
        'jira.connect',
        { siteUrl: 'https://fixture.invalid' },
        {
          envelope: {
            ...(jiraSetupStamp ? { jiraSetupStamp } : {}),
            executionHost: 'runtime:fixture-duplicate'
          }
        }
      )
    void send(stamp).catch(() => null)
    await flush()
    expect(first.held()?.aborted).toBe(false)
    expect(sharedCall).not.toHaveBeenCalled()
    await render(replacement.client, facts)
    await flush()
    expect(first.held()?.aborted).toBe(true)
    const next = page.getShellSession()?.jiraSetupStamp
    expect(next).toEqual(expect.any(String))
    expect(next).not.toBe(stamp)
    await expect(send(stamp)).resolves.toMatchObject({
      ok: false,
      error: { data: { jiraSetup: 'not-dispatched' } }
    })
    expect(replacement.landed).toEqual([])
    await render(replacement.client, { ...facts, runtimeId: 'fake-stale-runtime' })
    expect(page.getShellSession()?.jiraSetupStamp).toBeUndefined()
    await expect(send(next)).resolves.toMatchObject({ ok: false })
    expect(replacement.landed).toEqual([])
    await render(replacement.client, null)
    const earlier = page.sendRequest('repo.list')
    const later = page.sendRequest('worktree.list')
    await expect(send(next)).resolves.toMatchObject({
      ok: false,
      error: { data: { jiraSetup: 'not-dispatched' } }
    })
    expect(replacement.landed).toEqual([])
    await render(replacement.client, facts)
    await Promise.all([earlier, later])
    expect(replacement.landed).toEqual(['repo.list', 'worktree.list'])
    await expect(send(page.getShellSession()?.jiraSetupStamp)).resolves.toMatchObject({ ok: true })
    expect(replacement.landed).toEqual(['repo.list', 'worktree.list', 'jira.connect'])
    expect(sharedCall).not.toHaveBeenCalled()
  } finally {
    page.close()
    await act(async () => tree?.unmount())
  }
})
