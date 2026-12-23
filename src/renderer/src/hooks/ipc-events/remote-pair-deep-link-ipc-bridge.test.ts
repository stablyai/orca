// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state = {
    workspaceSessionReady: true,
    setRemotePairPrefill: vi.fn(),
    openSettingsTarget: vi.fn(),
    openSettingsPage: vi.fn()
  }
  const subscribers = new Set<(value: typeof state) => void>()
  return {
    state,
    subscribers,
    setRemotePairPrefill: state.setRemotePairPrefill,
    openSettingsTarget: state.openSettingsTarget,
    openSettingsPage: state.openSettingsPage,
    toastError: vi.fn(),
    isMainWindow: vi.fn(() => true),
    verifyAndAddFromPairingCode: vi.fn()
  }
})

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/lib/remote-pairing/remote-pairing-copy', () => ({
  translateHostAccessLinkError: (kind: string) => `error:${kind}`
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isMainWindow: mocks.isMainWindow
}))
vi.mock('../../store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: (value: typeof mocks.state) => void) => {
      mocks.subscribers.add(listener)
      return () => {
        mocks.subscribers.delete(listener)
      }
    }
  }
}))

import { registerRemotePairDeepLinkIpcBridge } from './remote-pair-deep-link-ipc-bridge'

const payload = {
  ok: true as const,
  accessLink: 'orca://pair?code=abc&name=Example',
  name: 'Example',
  source: 'example-app',
  displayEndpoint: '192.168.1.25:41000',
  endpointKind: 'lan' as const
}

function stubApi(
  consume: () => Promise<unknown>,
  onPending: (callback: () => void) => () => void = () => () => {}
): void {
  vi.stubGlobal('window', {
    api: {
      ui: { consumePendingRemotePair: consume, onRemotePairPending: onPending },
      runtimeEnvironments: { verifyAndAddFromPairingCode: mocks.verifyAndAddFromPairingCode }
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.subscribers.clear()
  mocks.state.workspaceSessionReady = true
  Object.values(mocks).forEach((mock) => {
    if (typeof mock === 'function' && 'mockReset' in mock) {
      mock.mockReset()
    }
  })
  mocks.isMainWindow.mockReturnValue(true)
  mocks.state.setRemotePairPrefill.mockReset()
  mocks.state.openSettingsTarget.mockReset()
  mocks.state.openSettingsPage.mockReset()
})

describe('remote pair deep-link IPC bridge', () => {
  it('prefills the add-server form, opens Settings, and never adds the server itself', async () => {
    const consume = vi.fn().mockResolvedValue(payload)
    stubApi(consume)
    registerRemotePairDeepLinkIpcBridge([])

    await vi.waitFor(() =>
      expect(mocks.setRemotePairPrefill).toHaveBeenCalledWith({
        accessLink: payload.accessLink,
        name: 'Example',
        source: 'example-app'
      })
    )
    expect(mocks.openSettingsTarget).toHaveBeenCalledWith({
      pane: 'servers',
      repoId: null,
      intent: 'add-remote-orca-server'
    })
    expect(mocks.openSettingsPage).toHaveBeenCalledTimes(1)
    expect(mocks.verifyAndAddFromPairingCode).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it.each(['expired-link', 'mobile-only'] as const)(
    'explains a %s link without navigating or adding a server',
    async (kind) => {
      const secret = 'SECRET-PAIRING-CODE'
      const consume = vi
        .fn()
        .mockResolvedValue({ ok: false, kind, message: `failed for ${secret}` })
      stubApi(consume)
      registerRemotePairDeepLinkIpcBridge([])

      await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(`error:${kind}`))
      expect(mocks.toastError.mock.calls.flat().join(' ')).not.toContain(secret)
      expect(mocks.setRemotePairPrefill).not.toHaveBeenCalled()
      expect(mocks.openSettingsTarget).not.toHaveBeenCalled()
      expect(mocks.openSettingsPage).not.toHaveBeenCalled()
      expect(mocks.verifyAndAddFromPairingCode).not.toHaveBeenCalled()
    }
  )

  it('leaves the pending link for the main window in secondary windows', async () => {
    mocks.isMainWindow.mockReturnValue(false)
    const consume = vi.fn().mockResolvedValue(payload)
    const onPending = vi.fn(() => () => {})
    stubApi(consume, onPending)
    registerRemotePairDeepLinkIpcBridge([])

    await Promise.resolve()
    expect(consume).not.toHaveBeenCalled()
    expect(onPending).not.toHaveBeenCalled()
  })

  it('handles repeat clicks with the latest payload and still requires user confirmation', async () => {
    const second = { ...payload, accessLink: 'orca://pair?code=def&name=Second', name: 'Second' }
    const doorbells: (() => void)[] = []
    const consume = vi.fn().mockResolvedValueOnce(payload).mockResolvedValueOnce(second)
    stubApi(consume, (callback) => {
      doorbells.push(callback)
      return () => {}
    })
    registerRemotePairDeepLinkIpcBridge([])

    await vi.waitFor(() => expect(mocks.setRemotePairPrefill).toHaveBeenCalledTimes(1))
    doorbells[0]?.()
    await vi.waitFor(() => expect(mocks.setRemotePairPrefill).toHaveBeenCalledTimes(2))
    expect(mocks.setRemotePairPrefill).toHaveBeenLastCalledWith({
      accessLink: second.accessLink,
      name: 'Second',
      source: 'example-app'
    })
    expect(mocks.verifyAndAddFromPairingCode).not.toHaveBeenCalled()
  })

  it('waits for workspace session readiness before consuming', async () => {
    mocks.state.workspaceSessionReady = false
    const consume = vi.fn().mockResolvedValue(payload)
    stubApi(consume)
    registerRemotePairDeepLinkIpcBridge([])
    expect(consume).not.toHaveBeenCalled()

    mocks.state.workspaceSessionReady = true
    mocks.subscribers.forEach((listener) => listener(mocks.state))
    await vi.waitFor(() => expect(consume).toHaveBeenCalledTimes(1))
  })
})
