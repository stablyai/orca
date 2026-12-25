import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotSettingsOffline } from './MobileBotSettingsOffline'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('lucide-react-native', () => ({ CloudOff: 'CloudOff' }))
vi.mock('../../components/feedback/LoadingSpinner', () => ({ LoadingSpinner: 'LoadingSpinner' }))

let tree: ReactTestRenderer | null = null

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

// A relayed server's client: it rides the paired desktop's connection, which stays up.
// Its last connect was long before this test, so the calm grace does not hold the line back.
const relayedClient: RpcClient = {
  sendRequest: async () => ({ id: 'request', ok: true as const, result: {} }),
  subscribe: () => () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => 0,
  updateTerminalSubscriptionViewport: () => {},
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}

function shownText(online?: boolean): string {
  const last = tree
  if (last) {
    act(() => last.unmount())
  }
  act(() => {
    tree = create(
      createElement(MobileBotSettingsOffline, {
        hostName: 'Build box',
        client: relayedClient,
        online
      })
    )
  })
  return tree!.root
    .findAll((node) => isHost(node, 'Text'))
    .map((node) => [node.props.children].flat().join(''))
    .join('\n')
}

it('says a relayed server is out over a kept list while the paired desktop stays connected', () => {
  expect(shownText(false)).toContain('Build box')
  expect(tree!.root.findAll((node) => isHost(node, 'CloudOff'))).toHaveLength(1)
})

it('stays hidden while the panel is online and the client is connected', () => {
  expect(shownText(true)).toBe('')
  expect(shownText(undefined)).toBe('')
})
