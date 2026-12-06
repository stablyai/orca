import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  bindTrackerAccount,
  trackerAccountWriteClient,
  type TrackerAccountBinding
} from '../../task-list/tracker-account-host'
import { renderMobileTasksJiraConnectDrawer } from './MobileTasksJiraConnectDrawer'
import { jiraAccountConnect } from './mobile-jira-operations'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../ui/components/Sheet', () => ({
  Sheet: ({
    visible,
    header,
    children
  }: {
    visible: boolean
    header: ReactNode
    children: ReactNode
  }) => createElement('Sheet', { visible }, visible ? [header, children] : null)
}))
vi.mock('../../../ui/components/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('TextField', props)
}))
vi.mock('../../../ui/components/sheet-header', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))
vi.mock('../../../ui/components/sheet-form', () => ({
  SheetForm: ({ children }: { children: ReactNode }) => createElement('SheetForm', null, children)
}))
vi.mock('../../../ui/components/Banner', () => ({
  Banner: (props: Record<string, unknown>) => createElement('Banner', props)
}))
vi.mock('../../../ui/components/Button', () => ({
  Button: (props: Record<string, unknown>) => createElement('Button', props)
}))
vi.mock('../../../ui/components/Text', () => ({
  Text: ({ children }: { children: ReactNode }) => createElement('Text', null, children)
}))
vi.mock('../../../ui/primitives', () => ({
  View: ({ children }: { children: ReactNode }) => createElement('View', null, children)
}))
vi.mock('../../../platform/external-links/external-link', () => ({
  openExternalLink: vi.fn()
}))

const CAPS = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]

function syntheticDesktop(state: { trackerAccountHost: string }) {
  const sent: { method: string; executionHost: unknown }[] = []
  const client: RpcClient = {
    sendRequest: vi.fn(async (method: string, _params?: unknown, options?: unknown) => {
      const envelope =
        typeof options === 'object' && options !== null && 'envelope' in options
          ? options.envelope
          : null
      const executionHost =
        typeof envelope === 'object' && envelope !== null && 'executionHost' in envelope
          ? envelope.executionHost
          : undefined
      sent.push({ method, executionHost })
      const reply = (result: unknown): RpcResponse => ({
        id: 'rpc-1',
        ok: true,
        result,
        _meta: { runtimeId: 'runtime-1' }
      })
      if (method === 'settings.get') {
        return reply({ settings: { trackerAccountHost: state.trackerAccountHost } })
      }
      return reply({ ok: true })
    }),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, sent }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

type DrawerHarness = {
  hostId: string
  client: RpcClient
  showJiraConnect: boolean
  taskUiReady: boolean
  jiraConnectSupported: boolean
  screenError: string
  bindingRef: { current: TrackerAccountBinding | null }
}

function makeModel(state: DrawerHarness, onConnect?: (pending: Promise<void>) => void) {
  const connectJiraAccount = (args: {
    siteUrl: string
    email: string
    apiToken: string
  }): Promise<void> => {
    const pending = (async () => {
      const target = await trackerAccountWriteClient(state.bindingRef, state.client, {
        pairedHostId: state.hostId,
        hostCapabilities: CAPS
      })
      await jiraAccountConnect.request(target, { ...args, authType: 'cloud' })
    })()
    onConnect?.(pending)
    return pending
  }
  return {
    client: state.client,
    hostId: state.hostId,
    jiraAccountBindingRef: state.bindingRef,
    jiraConnectSupported: state.jiraConnectSupported,
    showJiraConnect: state.showJiraConnect,
    taskUiReady: state.taskUiReady,
    connectJiraAccount,
    setShowJiraConnect: (next: boolean | ((current: boolean) => boolean)) => {
      state.showJiraConnect = typeof next === 'function' ? next(state.showJiraConnect) : next
    },
    setError: (next: string | ((current: string) => string)) => {
      state.screenError = typeof next === 'function' ? next(state.screenError) : next
    }
  }
}

function textFields(renderer: ReactTestRenderer) {
  return renderer.root.findAll((node) => String(node.type) === 'TextField')
}

function sheetHeader(renderer: ReactTestRenderer) {
  return renderer.root.find((node) => String(node.type) === 'SheetHeader')
}

function fillDraft(renderer: ReactTestRenderer): void {
  const fields = textFields(renderer)
  act(() => {
    fields[0]!.props.onChangeText('acme.atlassian.net')
    fields[1]!.props.onChangeText('dev@acme.com')
    fields[2]!.props.onChangeText('jira-secret-token')
  })
}

function draftValues(renderer: ReactTestRenderer): string[] {
  return textFields(renderer).map((node) => String(node.props.value))
}

describe('MobileTasksJiraConnectDrawer paired-host setup guard', () => {
  it('discards the draft immediately when paired-host context switches even while kept hydration leaves taskUiReady true', () => {
    const hostA = syntheticDesktop({ trackerAccountHost: 'runtime:server-a' })
    const hostB = syntheticDesktop({ trackerAccountHost: 'local' })
    const harness: DrawerHarness = {
      hostId: 'desktop-a',
      client: hostA.client,
      showJiraConnect: true,
      taskUiReady: true,
      jiraConnectSupported: true,
      screenError: '',
      bindingRef: { current: bindTrackerAccount(hostA.client, CAPS, 'desktop-a') }
    }

    act(() => {
      tree = create(renderMobileTasksJiraConnectDrawer(makeModel(harness)))
    })
    fillDraft(tree!)
    expect(draftValues(tree!)).toEqual(['acme.atlassian.net', 'dev@acme.com', 'jira-secret-token'])

    // Paired host switches to desktop-b while kept hydration keeps taskUiReady true.
    harness.hostId = 'desktop-b'
    harness.client = hostB.client
    act(() => {
      tree!.update(renderMobileTasksJiraConnectDrawer(makeModel(harness)))
    })
    expect(draftValues(tree!)).toEqual(['', '', ''])
  })

  it('closes, discards stale draft, and requires reopening setup when the tracker destination changes mid-setup', async () => {
    const desktopState = { trackerAccountHost: 'runtime:server-a' }
    const hostA = syntheticDesktop(desktopState)
    const harness: DrawerHarness = {
      hostId: 'desktop-a',
      client: hostA.client,
      showJiraConnect: true,
      taskUiReady: true,
      jiraConnectSupported: true,
      screenError: '',
      bindingRef: { current: bindTrackerAccount(hostA.client, CAPS, 'desktop-a') }
    }

    let lastConnect: Promise<void> | null = null
    act(() => {
      tree = create(
        renderMobileTasksJiraConnectDrawer(
          makeModel(harness, (pending) => {
            lastConnect = pending
          })
        )
      )
    })
    fillDraft(tree!)

    // Desktop switches its tracker host while the user had the Jira form filled in.
    desktopState.trackerAccountHost = 'local'
    await act(async () => {
      sheetHeader(tree!).props.confirm.onPress()
      await lastConnect?.catch(() => {})
    })

    expect(hostA.sent.some((call) => call.method === 'jira.connect')).toBe(false)
    expect(harness.showJiraConnect).toBe(false)
    expect(harness.bindingRef.current).toBeNull()
    expect(harness.screenError).toContain('Reopen setup')

    // Reopening starts clean and only then accepts the newly confirmed destination.
    harness.bindingRef.current = bindTrackerAccount(hostA.client, CAPS, 'desktop-a')
    harness.showJiraConnect = true
    act(() => {
      tree!.update(
        renderMobileTasksJiraConnectDrawer(
          makeModel(harness, (pending) => {
            lastConnect = pending
          })
        )
      )
    })
    expect(draftValues(tree!)).toEqual(['', '', ''])
    fillDraft(tree!)
    await act(async () => {
      sheetHeader(tree!).props.confirm.onPress()
      await lastConnect
    })
    expect(hostA.sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: 'local' })
    expect(harness.showJiraConnect).toBe(false)
  })

  it('ignores a late in-flight connect failure after the paired-host context changes', async () => {
    let rejectConnect!: (error: Error) => void
    let inFlight!: Promise<void>
    const hostA = syntheticDesktop({ trackerAccountHost: 'runtime:server-a' })
    const hostB = syntheticDesktop({ trackerAccountHost: 'local' })
    const harness: DrawerHarness = {
      hostId: 'desktop-a',
      client: hostA.client,
      showJiraConnect: true,
      taskUiReady: true,
      jiraConnectSupported: true,
      screenError: '',
      bindingRef: { current: bindTrackerAccount(hostA.client, CAPS, 'desktop-a') }
    }
    const baseModel = makeModel(harness)
    const pendingModel = {
      ...baseModel,
      connectJiraAccount: () => {
        inFlight = new Promise<void>((_resolve, reject) => {
          rejectConnect = reject
        })
        return inFlight
      }
    }

    act(() => {
      tree = create(renderMobileTasksJiraConnectDrawer(pendingModel))
    })
    fillDraft(tree!)
    act(() => {
      sheetHeader(tree!).props.confirm.onPress()
    })

    // Host switches while Host A's connect call is still in flight; Host B opens its own fresh sheet.
    harness.hostId = 'desktop-b'
    harness.client = hostB.client
    const hostBBinding = bindTrackerAccount(hostB.client, CAPS, 'desktop-b')
    harness.bindingRef.current = hostBBinding
    act(() => {
      tree!.update(renderMobileTasksJiraConnectDrawer(makeModel(harness)))
    })
    expect(draftValues(tree!)).toEqual(['', '', ''])

    await act(async () => {
      rejectConnect(new Error('Host A timed out'))
      await inFlight.catch(() => {})
    })

    // Host A's late failure must not close Host B's sheet, drop its binding, or leak an error into it.
    expect(harness.showJiraConnect).toBe(true)
    expect(harness.bindingRef.current).toBe(hostBBinding)
    expect(harness.screenError).toBe('')
    expect(
      tree!.root.findAll((node) => String(node.type) === 'Banner' && node.props.tone === 'danger')
    ).toEqual([])
  })
})
