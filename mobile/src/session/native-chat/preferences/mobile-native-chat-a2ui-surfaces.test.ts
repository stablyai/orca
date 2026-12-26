// The gate channel: the paired desktop's `nativeChatA2uiSurfaces` setting read through the
// host-preference projection, the CI-lines precedent's `unreported: false` (an older desktop
// reports nothing → no surfaces), and the hook's `!== true` collapse to a null context.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  A2UI_SURFACES_PREFERENCE,
  mobileNativeChatHostPreference
} from './mobile-native-chat-host-preference'
import { nativeChatA2uiSurfacesRead } from './mobile-native-chat-host-preference-operations'
import { useMobileNativeChatA2ui } from '../a2ui/use-mobile-native-chat-a2ui'
import type { MobileNativeChatA2uiContextValue } from '../a2ui/mobile-native-chat-a2ui-context'

const settingsReply = (settings: Record<string, unknown>): RpcResponse => ({
  id: 'r1',
  ok: true,
  result: { settings }
})

function fakeClient(settings: Record<string, unknown>): RpcClient {
  return {
    sendRequest: async () => settingsReply(settings),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    getGeneration: () => 0,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

describe('nativeChatA2uiSurfacesRead', () => {
  it('reads a reported true', () => {
    expect(
      nativeChatA2uiSurfacesRead.interpret(settingsReply({ nativeChatA2uiSurfaces: true }))
    ).toMatchObject({ accepted: true, value: true })
  })

  it('reads a reported false', () => {
    expect(
      nativeChatA2uiSurfacesRead.interpret(settingsReply({ nativeChatA2uiSurfaces: false }))
    ).toMatchObject({ accepted: true, value: false })
  })

  it('reads an older host that reports nothing as null', () => {
    expect(
      nativeChatA2uiSurfacesRead.interpret(settingsReply({ nativeChatCiResultLines: true }))
    ).toMatchObject({ accepted: true, value: null })
  })

  it('reads a non-boolean field as null', () => {
    expect(
      nativeChatA2uiSurfacesRead.interpret(settingsReply({ nativeChatA2uiSurfaces: 'yes' }))
    ).toMatchObject({ accepted: true, value: null })
  })
})

describe('A2UI_SURFACES_PREFERENCE', () => {
  it('stays off until the host reports it, the CI-lines precedent', () => {
    expect(A2UI_SURFACES_PREFERENCE.unreported).toBe(false)
    expect(A2UI_SURFACES_PREFERENCE.snapshotKey).toBe('nativeChatA2uiSurfaces')
    expect(A2UI_SURFACES_PREFERENCE.read).toBe(nativeChatA2uiSurfacesRead)
  })
})

describe('the host-preference channel', () => {
  it('publishes a reported true', async () => {
    const preference = mobileNativeChatHostPreference(
      fakeClient({ nativeChatA2uiSurfaces: true }),
      A2UI_SURFACES_PREFERENCE
    )
    let unsubscribe = (): void => {}
    await act(async () => {
      unsubscribe = preference.subscribe(() => {})
    })
    expect(preference.getSnapshot()).toBe(true)
    act(() => unsubscribe())
  })

  it('reads false while an older host reports nothing', async () => {
    const preference = mobileNativeChatHostPreference(
      fakeClient({ nativeChatCiResultLines: true }),
      A2UI_SURFACES_PREFERENCE
    )
    let unsubscribe = (): void => {}
    await act(async () => {
      unsubscribe = preference.subscribe(() => {})
    })
    expect(preference.getReportedSnapshot()).toBe(null)
    expect(preference.getSnapshot()).toBe(false)
    act(() => unsubscribe())
  })
})

describe('useMobileNativeChatA2ui', () => {
  let renderer: ReactTestRenderer | null = null
  let captured: MobileNativeChatA2uiContextValue | null | undefined

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    captured = undefined
  })

  function hookGate(pairedHostClient: RpcClient | null, sendAction: (line: string) => void): void {
    function Harness(): null {
      captured = useMobileNativeChatA2ui({
        pairedHostClient,
        sessionId: 'session-7',
        sendAction
      })
      return null
    }
    act(() => {
      renderer = create(createElement(Harness))
    })
  }

  it('yields the context while the gate reports true', async () => {
    const sendAction = vi.fn()
    hookGate(fakeClient({ nativeChatA2uiSurfaces: true }), sendAction)
    await act(async () => {})
    expect(captured?.sessionId).toBe('session-7')
    expect(captured?.sendAction).toBe(sendAction)
  })

  it('collapses an older host that reports nothing to null', async () => {
    hookGate(fakeClient({ nativeChatCiResultLines: true }), () => {})
    await act(async () => {})
    expect(captured).toBe(null)
  })

  it('collapses a reported false to null', async () => {
    hookGate(fakeClient({ nativeChatA2uiSurfaces: false }), () => {})
    await act(async () => {})
    expect(captured).toBe(null)
  })

  it('collapses a missing client to null', () => {
    hookGate(null, () => {})
    expect(captured).toBe(null)
  })
})
