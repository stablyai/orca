import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import {
  HOST_SESSION_ROUTE,
  hostStackRouteHref,
  navigateToHostStackRoute,
  type HostStackNavigationRoute,
  type HostStackRootNavigation,
  type HostStackRouter
} from '../../navigation/host-stack-navigation'
import { deriveHostFingerprint } from '../payload-identity/push-host-fingerprint'
import { pushNotificationRouteData } from '../foreground-delivery/push-receive'
import {
  getNotificationNavigationTarget,
  HOST_SHARED_AGENT_CHAT_ROUTE,
  HOST_SHARED_AGENT_ROUTE
} from './notification-routing'
import {
  notificationViewingOfRoute,
  sessionOfPageLocation,
  setNotificationViewingWorkspace,
  shouldSuppressNotificationWhileViewing
} from '../delivery-policy/notification-viewing-policy'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Platform: { OS: 'ios' }
}))
vi.mock('expo-notifications', () => ({}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {}
}))

const TEAMMATE_DESKTOP_KEY = Buffer.alloc(32, 1).toString('base64')
const OWNER_HOST_KEY = Buffer.alloc(32, 2).toString('base64')
const TEAMMATE_HOST_ID = 'host-teammate-mac'
const SHARE_ENV = 'shared-bot-share-alpha-1'
const SHARE_EXECUTION_HOST = `runtime:${SHARE_ENV}` as const
const CHAT_SESSION_ID = 'teammate-chat-42'
const OTHER_CHAT_SESSION_ID = 'teammate-chat-99'

afterEach(() => {
  setNotificationViewingWorkspace(null)
})

describe('shared-agent mobile push tap routing and viewing suppression', () => {
  it('routes a shared-agent push payload from the teammate’s desktop to /h/[hostId]/shared/[environmentId]/[sessionId]', () => {
    const fingerprint = deriveHostFingerprint(TEAMMATE_DESKTOP_KEY)
    const hosts = [{ id: TEAMMATE_HOST_ID, publicKeyB64: TEAMMATE_DESKTOP_KEY }]
    const pushData = {
      kind: 'alert',
      hostFingerprint: fingerprint,
      notificationId: 'attn-1',
      notificationEpoch: 'epoch-1',
      notificationSeq: 1,
      source: 'agent-task-complete',
      agentState: 'needs-input',
      worktreeId: 'folder:folder-alpha-1',
      paneKey: chatPaneKey(CHAT_SESSION_ID),
      executionHost: SHARE_EXECUTION_HOST
    }

    const routeData = pushNotificationRouteData(pushData, hosts, true)
    const target = getNotificationNavigationTarget(routeData, {
      knownHostIds: new Set([TEAMMATE_HOST_ID])
    })

    expect(target).toEqual({
      hostId: TEAMMATE_HOST_ID,
      sessionTarget: {
        name: HOST_SHARED_AGENT_CHAT_ROUTE,
        params: {
          hostId: TEAMMATE_HOST_ID,
          environmentId: SHARE_ENV,
          sessionId: CHAT_SESSION_ID
        }
      }
    })
    expect(hostStackRouteHref(target!.sessionTarget!)).toEqual({
      pathname: '/h/[hostId]/shared/[environmentId]/[sessionId]',
      params: {
        hostId: TEAMMATE_HOST_ID,
        environmentId: SHARE_ENV,
        sessionId: CHAT_SESSION_ID
      }
    })

    // Navigating from Home pushes the shared-agent chat route directly.
    const pushed: unknown[] = []
    const dispatched: unknown[] = []
    const router: HostStackRouter = {
      push: (route) => pushed.push(route),
      replace: () => {}
    }
    const navigation: HostStackRootNavigation = {
      addListener: () => () => {},
      dispatch: (action) => dispatched.push(action),
      getState: () => ({ routes: [{ key: 'home', name: 'index' }] })
    }
    navigateToHostStackRoute(navigation, router, TEAMMATE_HOST_ID, target!.sessionTarget!, true)
    expect(pushed).toEqual([hostStackRouteHref(target!.sessionTarget!)])
    expect(dispatched).toEqual([])

    // Tapping again while already viewing that exact shared-agent chat updates in place without stacking a copy.
    const focusedParams: Record<string, unknown> = {
      hostId: TEAMMATE_HOST_ID,
      environmentId: SHARE_ENV,
      sessionId: CHAT_SESSION_ID
    }
    const focusedRoute: HostStackNavigationRoute = {
      key: 'shared-chat-route',
      name: HOST_SHARED_AGENT_CHAT_ROUTE,
      params: focusedParams
    }
    const focusedNav: HostStackRootNavigation = {
      addListener: () => () => {},
      dispatch: (action) => dispatched.push(action),
      getState: () => ({
        routes: [
          {
            key: 'h-group',
            name: 'h',
            state: {
              key: 'host-stack',
              index: 0,
              routes: [focusedRoute]
            }
          }
        ]
      })
    }
    navigateToHostStackRoute(focusedNav, router, TEAMMATE_HOST_ID, target!.sessionTarget!, true)
    expect(pushed).toHaveLength(1)
    expect(dispatched).toEqual([
      {
        type: 'SET_PARAMS',
        target: 'host-stack',
        source: 'shared-chat-route',
        payload: {
          params: {
            hostId: TEAMMATE_HOST_ID,
            environmentId: SHARE_ENV,
            sessionId: CHAT_SESSION_ID
          }
        }
      }
    ])
  })

  it('falls back to the shared-agent page without a chat paneKey, drops unpaired fingerprints, and keeps paired-server routing on session', () => {
    const hosts = [{ id: TEAMMATE_HOST_ID, publicKeyB64: TEAMMATE_DESKTOP_KEY }]

    // Owner host fingerprint (not paired to teammate's phone) is dropped.
    expect(
      pushNotificationRouteData(
        {
          kind: 'alert',
          hostFingerprint: deriveHostFingerprint(OWNER_HOST_KEY),
          executionHost: SHARE_EXECUTION_HOST,
          paneKey: chatPaneKey(CHAT_SESSION_ID)
        },
        hosts,
        true
      )
    ).toBeNull()

    // Shared agent push without a chat paneKey opens the shared-agent page.
    const fallback = getNotificationNavigationTarget({
      hostId: TEAMMATE_HOST_ID,
      executionHost: SHARE_EXECUTION_HOST,
      worktreeId: 'folder:folder-alpha-1'
    })
    expect(fallback?.sessionTarget).toEqual({
      name: HOST_SHARED_AGENT_ROUTE,
      params: { hostId: TEAMMATE_HOST_ID, environmentId: SHARE_ENV }
    })

    // Non-shared paired server keeps routing to the workspace session screen.
    const pairedServer = getNotificationNavigationTarget({
      hostId: TEAMMATE_HOST_ID,
      executionHost: 'runtime:paired-server-1',
      worktreeId: 'folder:folder-alpha-1',
      paneKey: chatPaneKey(CHAT_SESSION_ID)
    })
    expect(pairedServer?.sessionTarget?.name).toBe(HOST_SESSION_ROUTE)
    expect(pairedServer?.sessionTarget?.params.executionHost).toBe('runtime:paired-server-1')
  })

  it('suppresses foreground pushes only while viewing that exact shared-agent chat', () => {
    const viewing = notificationViewingOfRoute(
      `/h/${TEAMMATE_HOST_ID}/shared/${SHARE_ENV}/${CHAT_SESSION_ID}`,
      {
        hostId: TEAMMATE_HOST_ID,
        environmentId: SHARE_ENV,
        sessionId: CHAT_SESSION_ID
      }
    )
    setNotificationViewingWorkspace(viewing)

    expect(
      shouldSuppressNotificationWhileViewing(
        {
          executionHost: SHARE_EXECUTION_HOST,
          paneKey: chatPaneKey(CHAT_SESSION_ID),
          worktreeId: 'folder:folder-alpha-1'
        },
        TEAMMATE_HOST_ID,
        true
      )
    ).toBe(true)

    expect(
      shouldSuppressNotificationWhileViewing(
        {
          executionHost: SHARE_EXECUTION_HOST,
          paneKey: chatPaneKey(OTHER_CHAT_SESSION_ID),
          worktreeId: 'folder:folder-alpha-1'
        },
        TEAMMATE_HOST_ID,
        true
      )
    ).toBe(false)

    expect(
      sessionOfPageLocation(
        `/h/${TEAMMATE_HOST_ID}/shared/${SHARE_ENV}/${CHAT_SESSION_ID}?title=Hi`
      )
    ).toEqual({
      sharedSessionId: CHAT_SESSION_ID,
      executionHost: SHARE_EXECUTION_HOST
    })
  })
})
