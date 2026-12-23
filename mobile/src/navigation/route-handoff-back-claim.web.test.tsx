import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import { BRIDGE_PROTOCOL_VERSION } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { createBridgeInitFrame } from '../mobile-web-shell/bridge/protocol/bridge-init-frame'
import { RpcClientProvider } from '../transport/connection/client-context.web'
import { BackClaimScopeContext, RouteBackActiveContext, RouteShownContext } from './route-shown'
import { useRouteHandoff } from './route-handoff.web'
import { useBackClaim } from './use-back-claim.web'

const routerBack = vi.hoisted(() => vi.fn())

vi.mock('expo-router', () => ({
  useCanGoBack: () => true,
  useRouter: () => ({ canGoBack: () => true, back: routerBack })
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  routerBack.mockClear()
})

function LateRouteHandoffChild() {
  useRouteHandoff()
  return null
}

function connectedPage() {
  let deliverFromShell: ((json: string) => void) | null = null
  const client = createBridgeRpcClient({
    send: () => {},
    onMessage: (listener) => {
      deliverFromShell = listener
      return () => {}
    }
  })
  deliverFromShell!(
    JSON.stringify(
      createBridgeInitFrame({
        sessionId: 'sess-1',
        buildId: 'test-build',
        connection: {
          state: 'connected',
          reconnectAttempt: 0,
          lastConnectedAt: 1,
          lastInboundAt: 1,
          generation: 1
        },
        route: { pathname: '/h/host-1/session/wt-1', params: {} },
        pageRoutes: ['/h/[hostId]/session/[worktreeId]'],
        granted: ['navigate', 'back-claim'],
        host: { id: 'host-1', name: 'Mac', endpoint: 'wss://example.test', lastConnected: 1 },
        storage: {}
      })
    )
  )
  return {
    client,
    pressBack: () =>
      act(() => deliverFromShell?.(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'back' })))
  }
}

function Screen({ dirty, onGuard, late }: { dirty: boolean; onGuard: () => void; late: boolean }) {
  useRouteHandoff()
  useBackClaim(
    dirty
      ? () => {
          onGuard()
          return true
        }
      : null
  )
  return late ? <LateRouteHandoffChild /> : null
}

it('keeps a leave guard above later screen and layout pops', () => {
  const { client, pressBack } = connectedPage()
  const onGuard = vi.fn()
  const render = (dirty: boolean, late: boolean, active = true) => (
    <RpcClientProvider client={client}>
      <BackClaimScopeContext value="screen">
        <RouteBackActiveContext value={active}>
          <Screen dirty={dirty} onGuard={onGuard} late={late} />
        </RouteBackActiveContext>
      </BackClaimScopeContext>
      {late ? <LateRouteHandoffChild /> : null}
    </RpcClientProvider>
  )

  act(() => {
    tree = create(render(false, false))
  })
  act(() => tree?.update(render(true, false)))
  act(() => tree?.update(render(true, true)))
  pressBack()

  expect(onGuard).toHaveBeenCalledTimes(1)
  expect(routerBack).not.toHaveBeenCalled()

  // The incoming screen has suspended. Only the layout can pop it.
  act(() => tree?.update(render(true, true, false)))
  pressBack()

  expect(routerBack).toHaveBeenCalledTimes(1)
  expect(onGuard).toHaveBeenCalledTimes(1)

  routerBack.mockClear()
  act(() => tree?.update(render(false, true)))
  pressBack()

  expect(routerBack).toHaveBeenCalledTimes(1)
})

it('pops a screen pushed over one that holds a leave guard', () => {
  const { client, pressBack } = connectedPage()
  const onGuard = vi.fn()
  const render = (pushed: boolean) => (
    <RpcClientProvider client={client}>
      <BackClaimScopeContext value="under">
        <Screen dirty onGuard={onGuard} late={false} />
      </BackClaimScopeContext>
      {pushed ? (
        <BackClaimScopeContext value="pushed">
          <LateRouteHandoffChild />
        </BackClaimScopeContext>
      ) : null}
    </RpcClientProvider>
  )

  act(() => {
    tree = create(render(false))
  })
  act(() => tree?.update(render(true)))
  pressBack()

  expect(routerBack).toHaveBeenCalledTimes(1)
  expect(onGuard).not.toHaveBeenCalled()
})

it('prevents a hidden underlying screen from claiming Back over the pushed screen on top', () => {
  const { client, pressBack } = connectedPage()
  const onHiddenGuard = vi.fn()
  const render = (pushed: boolean, hiddenLateClaim: boolean) => (
    <RpcClientProvider client={client}>
      <BackClaimScopeContext value="under">
        <RouteShownContext value={!pushed}>
          <Screen dirty={hiddenLateClaim} onGuard={onHiddenGuard} late={false} />
        </RouteShownContext>
      </BackClaimScopeContext>
      {pushed ? (
        <BackClaimScopeContext value="pushed">
          <RouteShownContext value={true}>
            <LateRouteHandoffChild />
          </RouteShownContext>
        </BackClaimScopeContext>
      ) : null}
    </RpcClientProvider>
  )

  act(() => {
    tree = create(render(false, false))
  })
  act(() => tree?.update(render(true, false)))
  // Simulate a hidden screen gaining a new top Back claim while covered (e.g. layout/state update).
  act(() => tree?.update(render(true, true)))
  pressBack()

  expect(routerBack).toHaveBeenCalledTimes(1)
  expect(onHiddenGuard).not.toHaveBeenCalled()

  // Once the pushed screen pops and the underlying screen is shown again, its guard is active.
  routerBack.mockClear()
  act(() => tree?.update(render(false, true)))
  pressBack()

  expect(onHiddenGuard).toHaveBeenCalledTimes(1)
  expect(routerBack).not.toHaveBeenCalled()
})

function Sheet({ onClose }: { onClose: () => void }) {
  useBackClaim(() => {
    onClose()
    return true
  })
  return null
}

function GuardedScreen({
  sheet,
  onGuard,
  onClose
}: {
  sheet: boolean
  onGuard: () => void
  onClose: () => void
}) {
  useBackClaim(() => {
    onGuard()
    return true
  })
  return sheet ? <Sheet onClose={onClose} /> : null
}

it('keeps a later-opened sheet above its screen leave guard after the screen was covered', () => {
  const { client, pressBack } = connectedPage()
  const onGuard = vi.fn()
  const onClose = vi.fn()
  const render = (shown: boolean, sheet: boolean) => (
    <RpcClientProvider client={client}>
      <BackClaimScopeContext value="under">
        <RouteShownContext value={shown}>
          <GuardedScreen sheet={sheet} onGuard={onGuard} onClose={onClose} />
        </RouteShownContext>
      </BackClaimScopeContext>
    </RpcClientProvider>
  )

  act(() => {
    tree = create(render(true, false))
  })
  act(() => tree?.update(render(true, true)))
  act(() => tree?.update(render(false, true)))
  act(() => tree?.update(render(true, true)))
  pressBack()

  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onGuard).not.toHaveBeenCalled()
})
