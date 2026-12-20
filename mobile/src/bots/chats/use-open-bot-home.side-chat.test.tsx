import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { HostBot } from '../core/host-bots-read'
import { useOpenBotHome, type BotHomePlace } from './use-open-bot-home'

const mocks = vi.hoisted(() => {
  let clients: { hostId: string; client: RpcClient }[] = []
  return {
    openMobileSession: vi.fn(),
    alert: vi.fn(),
    triggerError: vi.fn(),
    getClients: () => clients,
    setClients: (next: { hostId: string; client: RpcClient }[]) => {
      clients = next
    }
  }
})

vi.mock('react-native', () => ({
  Alert: { alert: mocks.alert }
}))

vi.mock('../../session/use-open-mobile-session', () => ({
  useOpenMobileSession: () => mocks.openMobileSession
}))

vi.mock('../../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({
    getExistingClient: (hostId: string) =>
      mocks.getClients().find((entry) => entry.hostId === hostId)?.client ?? null
  })
}))

vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: mocks.triggerError
}))

const BOT: HostBot = {
  id: 'bot-1',
  name: 'Pilot',
  folderWorkspaceId: 'home-bot-1'
}

type SendRequestFn = (
  method: string,
  params?: unknown,
  options?: SendRequestOptions
) => Promise<RpcResponse>

function createFakeClient(sendRequest: SendRequestFn): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

let openBotHome: ReturnType<typeof useOpenBotHome> | undefined
let renderer: ReactTestRenderer | undefined

function Probe() {
  openBotHome = useOpenBotHome()
  return null
}

function renderHook(): ReturnType<typeof useOpenBotHome> {
  act(() => {
    renderer = create(createElement(Probe))
  })
  if (!openBotHome) {
    throw new Error('Hook did not mount')
  }
  return openBotHome
}

beforeEach(() => {
  openBotHome = undefined
  mocks.setClients([])
  mocks.openMobileSession.mockReset()
  mocks.alert.mockReset()
  mocks.triggerError.mockReset()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

describe('useOpenBotHome newSideChat', () => {
  it('starts a side chat via bots.session.start on local and relayed hosts and opens its chat pane', async () => {
    const sendRequest = vi.fn<SendRequestFn>().mockResolvedValue({
      id: 'req-1',
      ok: true,
      result: { sessionId: 'side-session-42' }
    })
    mocks.setClients([{ hostId: 'paired-1', client: createFakeClient(sendRequest) }])
    const open = renderHook()

    const localPlace: BotHomePlace = {
      pairedHostId: 'paired-1',
      executionHost: LOCAL_EXECUTION_HOST_ID
    }
    open(localPlace, BOT, { newSideChat: true })
    await flushMicrotasks()

    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.session.start',
      { botId: 'bot-1' },
      { failWhenDisconnected: true }
    )
    expect(mocks.openMobileSession).toHaveBeenCalledWith({
      hostId: 'paired-1',
      worktreeId: 'folder:home-bot-1',
      name: 'Pilot',
      paneKey: chatPaneKey('side-session-42'),
      standalone: false
    })

    sendRequest.mockClear()
    mocks.openMobileSession.mockClear()
    sendRequest.mockResolvedValue({
      id: 'req-2',
      ok: true,
      result: { sessionId: 'relayed-side-99' }
    })

    const relayedPlace: BotHomePlace = {
      pairedHostId: 'paired-1',
      executionHost: 'runtime:srv-1'
    }
    open(relayedPlace, BOT, { newSideChat: true })
    await flushMicrotasks()

    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.session.start',
      { botId: 'bot-1' },
      { failWhenDisconnected: true, envelope: { executionHost: 'runtime:srv-1' } }
    )
    expect(mocks.openMobileSession).toHaveBeenCalledWith({
      hostId: 'paired-1',
      worktreeId: 'folder:home-bot-1',
      name: 'Pilot',
      paneKey: chatPaneKey('relayed-side-99'),
      standalone: false,
      executionHost: 'runtime:srv-1'
    })
  })

  it('drops navigation and alerts when superseded before bots.session.start settles', async () => {
    const pendingSuccess = deferred<RpcResponse>()
    const sendRequest = vi.fn<SendRequestFn>().mockReturnValueOnce(pendingSuccess.promise)
    mocks.setClients([{ hostId: 'paired-1', client: createFakeClient(sendRequest) }])
    const open = renderHook()

    let isCurrent = true
    open({ pairedHostId: 'paired-1', executionHost: LOCAL_EXECUTION_HOST_ID }, BOT, {
      newSideChat: true,
      current: () => isCurrent
    })

    isCurrent = false
    pendingSuccess.resolve({
      id: 'req-1',
      ok: true,
      result: { sessionId: 'stale-session' }
    })
    await flushMicrotasks()

    expect(mocks.openMobileSession).not.toHaveBeenCalled()
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(mocks.triggerError).not.toHaveBeenCalled()

    const pendingFailure = deferred<RpcResponse>()
    sendRequest.mockReturnValueOnce(pendingFailure.promise)
    let isSecondCurrent = true
    open({ pairedHostId: 'paired-1', executionHost: LOCAL_EXECUTION_HOST_ID }, BOT, {
      newSideChat: true,
      current: () => isSecondCurrent
    })

    isSecondCurrent = false
    pendingFailure.reject(new Error('network lost'))
    await flushMicrotasks()

    expect(mocks.openMobileSession).not.toHaveBeenCalled()
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(mocks.triggerError).not.toHaveBeenCalled()
  })

  it('triggers error haptics and alerts on structured refusal, generic error, or disconnected host without opening Home Chat', async () => {
    const refusalError = Object.assign(new Error('refused'), {
      response: {
        ok: false,
        error: {
          code: 'structured_agent_session_unsupported',
          message: 'Unsupported',
          data: {
            refusal: {
              code: 'structured_agent_session_unsupported',
              message: 'Unsupported'
            }
          }
        }
      }
    })
    const sendRequest = vi
      .fn<SendRequestFn>()
      .mockRejectedValueOnce(refusalError)
      .mockRejectedValueOnce(new Error('boom'))
    mocks.setClients([{ hostId: 'paired-1', client: createFakeClient(sendRequest) }])
    const open = renderHook()
    const place: BotHomePlace = {
      pairedHostId: 'paired-1',
      executionHost: LOCAL_EXECUTION_HOST_ID
    }

    open(place, BOT, { newSideChat: true })
    await flushMicrotasks()
    expect(mocks.triggerError).toHaveBeenCalledTimes(1)
    expect(mocks.alert).toHaveBeenCalledTimes(1)
    expect(mocks.alert.mock.calls[0]?.[0]).toEqual(expect.any(String))
    expect(mocks.alert.mock.calls[0]?.[0]).not.toBe('Couldn’t start the chat')
    expect(mocks.openMobileSession).not.toHaveBeenCalled()

    open(place, BOT, { newSideChat: true })
    await flushMicrotasks()
    expect(mocks.triggerError).toHaveBeenCalledTimes(2)
    expect(mocks.alert).toHaveBeenCalledTimes(2)
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t start the chat')
    expect(mocks.openMobileSession).not.toHaveBeenCalled()

    // Disconnected host (no client): alerts and never falls back to Home Chat.
    mocks.setClients([])
    open(place, BOT, { newSideChat: true })
    expect(mocks.triggerError).toHaveBeenCalledTimes(3)
    expect(mocks.alert).toHaveBeenCalledTimes(3)
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t start the chat')
    expect(mocks.openMobileSession).not.toHaveBeenCalled()
  })
})
