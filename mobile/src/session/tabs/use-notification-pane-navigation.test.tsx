import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredSessionOpenSource } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { SessionShellRequestScope } from '../session-shell-request'
import type { OpenMobileNativeSessionOptions } from '../use-mobile-structured-session-opening'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { SwitchSessionTabOptions } from './use-mobile-session-tab-switching'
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
const secondChat: MobileSessionTab = {
  type: 'agent-session',
  id: 'structured-agent-session-chat-2',
  sessionId: 'chat-2',
  agent: 'claude',
  title: 'Follow-up',
  isActive: false
}
const HOME = '/h/host-1/session/wt-1'

let intents = 0
function nextIntent(): string {
  intents += 1
  return `tap-${intents}`
}

// One session screen: its URL is the route it was pushed or booted at.
function mountScreen(url: Record<string, string>, tabs: MobileSessionTab[] = [chat]) {
  shell.url = { hostId: 'host-1', ...url }
  const worktreeId = url.worktreeId
  const openNativeSession = vi.fn(
    async (_source: StructuredSessionOpenSource, _options?: OpenMobileNativeSessionOptions) =>
      undefined
  )
  const switchSessionTab = vi.fn(
    (_tab: MobileSessionTab, _options?: SwitchSessionTabOptions) => undefined
  )
  function Harness() {
    useNotificationPaneNavigation({
      sessionTabs: tabs,
      terminalsLoaded: true,
      connState: 'connected',
      switchSessionTab,
      worktreeId,
      openNativeSession
    })
    return null
  }
  act(() => {
    renderers.push(create(createElement(SessionShellRequestScope, null, createElement(Harness))))
  })
  return { openNativeSession, switchSessionTab }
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
  const { switchSessionTab } = mountScreen({ worktreeId: 'wt-1', ...(delivered ? {} : request) })
  if (delivered) {
    publish(request)
  }
  publish({ [SESSION_PANE_INTENT_PARAM]: intent })
  expect(switchSessionTab).toHaveBeenCalledTimes(1)
}

it('switches optimistically again for a second tap on the same known chat before the first is acknowledged', () => {
  shell.route = { pathname: HOME }
  const { openNativeSession, switchSessionTab } = mountScreen({ worktreeId: 'wt-1' })

  publish({ paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })
  publish({ paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })

  expect(switchSessionTab).toHaveBeenCalledTimes(2)
  expect(openNativeSession).not.toHaveBeenCalled()
})

it.each([{ delivered: false }, { delivered: true }])(
  'opens a pane pushed in-page at the document pathname once after a spent tap (%o)',
  ({ delivered }) => {
    mountSpentHome(delivered)

    const { switchSessionTab } = mountScreen({
      worktreeId: 'wt-1',
      paneKey: chatPaneKey('chat'),
      [SESSION_PANE_INTENT_PARAM]: nextIntent()
    })

    expect(switchSessionTab).toHaveBeenCalledTimes(1)
  }
)

it('leaves an unclaimed shell request to the screen at its pathname', () => {
  shell.route = {
    pathname: HOME,
    params: { paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() }
  }

  const { openNativeSession, switchSessionTab } = mountScreen({ worktreeId: 'wt-2' })

  expect(switchSessionTab).not.toHaveBeenCalled()
  expect(openNativeSession).not.toHaveBeenCalled()
})

it('falls back to openNativeSession with failedTabId on rejected activation and ignores superseded failures', () => {
  shell.route = { pathname: HOME }
  const { openNativeSession, switchSessionTab } = mountScreen({ worktreeId: 'wt-1' }, [
    chat,
    secondChat
  ])

  publish({ paneKey: chatPaneKey('chat-2'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })
  const firstFallback = switchSessionTab.mock.calls[0]?.[1]?.onActivationFailed
  expect(firstFallback).toBeTypeOf('function')

  // A newer tap supersedes the first attempt, so a late rejection for chat-2 must not fire.
  publish({ paneKey: chatPaneKey('chat'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })
  firstFallback?.()
  expect(openNativeSession).not.toHaveBeenCalled()

  // A rejection for the active attempt falls back to openNativeSession with its failedTabId and cancellation guard.
  const secondFallback = switchSessionTab.mock.calls[1]?.[1]?.onActivationFailed
  secondFallback?.()
  expect(openNativeSession).toHaveBeenCalledWith(
    {
      kind: 'notification',
      sessionId: chat.sessionId,
      worktreeId: 'wt-1',
      agent: chat.agent
    },
    expect.objectContaining({ failedTabId: chat.id, isCancelled: expect.any(Function) })
  )
  const isCancelled = openNativeSession.mock.calls[0]?.[1]?.isCancelled
  expect(isCancelled?.()).toBe(false)
  publish({ paneKey: chatPaneKey('chat-2'), [SESSION_PANE_INTENT_PARAM]: nextIntent() })
  expect(isCancelled?.()).toBe(true)
})

it('opens a group member chat through the opener even with its tab here', () => {
  const member: MobileSessionTab = { ...chat, id: 'member-tab', sessionId: 'bot-group-member-1' }
  shell.route = { pathname: HOME }
  const { openNativeSession, switchSessionTab } = mountScreen({ worktreeId: 'wt-1' }, [
    chat,
    member
  ])

  publish({ paneKey: chatPaneKey(member.sessionId), [SESSION_PANE_INTENT_PARAM]: nextIntent() })

  expect(switchSessionTab).not.toHaveBeenCalled()
  expect(openNativeSession).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: member.sessionId }),
    expect.anything()
  )
})
