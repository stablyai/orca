import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { useSessionRouteRequest } from '../use-session-route-request'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { SessionShellRequestScope } from '../session-shell-request'
import type { MobileSessionTab } from './mobile-session-tabs'
import { liveItemPaneKey } from './notification-pane-tab'
import { useNotificationPaneNavigation } from './use-notification-pane-navigation'

const shell = vi.hoisted(
  (): {
    route: BridgeInitRoute | null
    url: Record<string, string>
    listeners: Set<(route: BridgeInitRoute | null) => void>
  } => ({ route: null, url: {}, listeners: new Set() })
)

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => shell.url,
  useNavigation: () => ({ setParams: () => undefined })
}))
vi.mock('../../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => ({
    getShellSession: () => ({ route: shell.route }),
    clearRouteParam: () => undefined,
    onRouteUpdate: (listener: (route: BridgeInitRoute | null) => void) => {
      shell.listeners.add(listener)
      return () => shell.listeners.delete(listener)
    }
  })
}))

const renderers: ReactTestRenderer[] = []

afterEach(() => {
  act(() => renderers.splice(0).forEach((renderer) => renderer.unmount()))
  shell.route = null
  shell.url = {}
})

const chat: MobileSessionTab = {
  type: 'agent-session',
  id: 'structured-agent-session-chat',
  sessionId: 'chat',
  agent: 'claude',
  title: 'Release check',
  isActive: false
}
const HOME = '/h/host-1/session/wt-1'

let intents = 0
function nextIntent(): string {
  intents += 1
  return `tap-${intents}`
}

// One session screen: its URL is the route it was pushed or booted at.
function mountScreen(url: Record<string, string>, onUnavailable = () => {}, routeShown = true) {
  shell.url = { hostId: 'host-1', ...url }
  const worktreeId = url.worktreeId
  const openNativeSession = vi.fn(async () => undefined)
  // The controller spreads its whole session model in, shown flag included.
  const session = { routeShownRef: { current: routeShown } }
  function Harness() {
    useNotificationPaneNavigation({
      ...session,
      paneRequest: useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM),
      onUnavailable,
      sessionTabs: [chat],
      terminalsLoaded: true,
      connState: 'connected',
      switchSessionTab: vi.fn(),
      worktreeId,
      openNativeSession
    })
    return null
  }
  act(() => {
    renderers.push(create(createElement(SessionShellRequestScope, null, createElement(Harness))))
  })
  return openNativeSession
}

function publish(params: Record<string, string>) {
  const route = { pathname: HOME, params }
  shell.route = route
  act(() => shell.listeners.forEach((listener) => listener(route)))
}

// The document's screen at HOME applies one tap, from its boot route or delivered after mounting, which the shell then acknowledges.
function mountSpentHome(delivered: boolean) {
  const intent = nextIntent()
  const request = { paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: intent }
  shell.route = delivered ? { pathname: HOME } : { pathname: HOME, params: request }
  const openNativeSession = mountScreen({ worktreeId: 'wt-1', ...(delivered ? {} : request) })
  if (delivered) {
    publish(request)
  }
  publish({ [SESSION_PANE_INTENT_PARAM]: intent })
  expect(openNativeSession).toHaveBeenCalledTimes(1)
}

it('opens the chat again for a second tap on the same pane before the first is acknowledged', () => {
  shell.route = { pathname: HOME }
  const openNativeSession = mountScreen({ worktreeId: 'wt-1' })

  publish({ paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })
  publish({ paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })

  expect(openNativeSession).toHaveBeenCalledTimes(2)
})

it.each([{ delivered: false }, { delivered: true }])(
  'opens a pane pushed in-page at the document pathname once after a spent tap (%o)',
  ({ delivered }) => {
    mountSpentHome(delivered)

    const openNativeSession = mountScreen({
      worktreeId: 'wt-1',
      paneKey: chatPaneKey('chat'),
      [SESSION_PANE_INTENT_PARAM]: nextIntent()
    })

    expect(openNativeSession).toHaveBeenCalledTimes(1)
  }
)

it('leaves an unclaimed shell request to the screen at its pathname', () => {
  shell.route = {
    pathname: HOME,
    params: { paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() }
  }

  const openNativeSession = mountScreen({ worktreeId: 'wt-2' })

  expect(openNativeSession).not.toHaveBeenCalled()
})

it('reports a missing item session while another screen covers the route', () => {
  const onUnavailable = vi.fn()
  const openNativeSession = mountScreen(
    {
      worktreeId: 'wt-1',
      paneKey: liveItemPaneKey(chatPaneKey('closed')),
      [SESSION_PANE_INTENT_PARAM]: nextIntent()
    },
    onUnavailable,
    false
  )

  expect(onUnavailable).toHaveBeenCalledTimes(1)
  expect(openNativeSession).not.toHaveBeenCalled()
})
