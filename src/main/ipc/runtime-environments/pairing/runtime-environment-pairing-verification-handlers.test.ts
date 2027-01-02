import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, args: unknown) => unknown

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  verify: vi.fn(),
  publish: vi.fn(async () => {})
}))

vi.mock('../../../runtime/environments/pairing/runtime-environment-pairing-verification', () => ({
  verifyAndAddRuntimeEnvironmentFromPairingCode: mocks.verify
}))
vi.mock(
  '../../../runtime/environments/pairing/runtime-environment-verified-pairing-publish',
  () => ({
    publishVerifiedPairing: mocks.publish
  })
)

import { PAIRING_VERIFICATION_CANCEL_CHANNEL } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { registerRuntimeEnvironmentPairingVerificationHandlers } from './runtime-environment-pairing-verification-handlers'

type FakeSender = EventEmitter & {
  id: number
  isDestroyed: () => boolean
  send: ReturnType<typeof vi.fn>
  destroy: () => void
}

function createFakeSender(id: number): FakeSender {
  let destroyed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the emitter gets its FakeSender members on the following lines.
  const sender = new EventEmitter() as FakeSender
  sender.id = id
  sender.isDestroyed = () => destroyed
  sender.send = vi.fn()
  sender.destroy = () => {
    destroyed = true
    sender.emit('destroyed')
  }
  return sender
}

function verifyHandler() {
  const handler = mocks.handlers.get('runtimeEnvironments:verifyAndAddFromPairingCode')
  if (!handler) {
    throw new Error('verify handler not registered')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ipcMain.handle stores the verify handler with this event and args shape.
  return handler as (
    event: { sender: FakeSender },
    args: {
      name: string
      pairingCode: string
      requestId?: string
      cancelToken?: string
    }
  ) => Promise<unknown>
}

function cancelHandler() {
  const handler = mocks.handlers.get(PAIRING_VERIFICATION_CANCEL_CHANNEL)
  if (!handler) {
    throw new Error('cancel handler not registered')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ipcMain.handle stores the cancel handler with this event and args shape.
  return handler as (
    event: { sender: FakeSender },
    args: { requestId?: unknown; cancelToken?: unknown }
  ) => unknown
}

const ARGS = { name: 'Office', pairingCode: 'orca://pair?code=x' }

function abortableVerification() {
  return (_path: string, _args: unknown, options: { signal?: AbortSignal }): Promise<unknown> => {
    if (options.signal?.aborted) {
      return Promise.resolve({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    }
    return new Promise((resolve) => {
      options.signal?.addEventListener(
        'abort',
        () => resolve({ ok: false, kind: 'cancelled', message: 'Cancelled.' }),
        { once: true }
      )
    })
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.verify.mockReset()
  mocks.publish.mockReset()
  mocks.publish.mockResolvedValue(undefined)
  registerRuntimeEnvironmentPairingVerificationHandlers(
    {
      getUserDataPath: () => '/tmp/user-data',
      invalidateTransport: vi.fn(),
      isFullTrustDocument: () => true
    },
    {
      handle: (
        channel: string,
        listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
      ) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registrar hands back the same listeners this fake stored, and the tests invoke them with the narrower event shape they cast to below.
        mocks.handlers.set(channel, listener as IpcHandler)
      }
    }
  )
})

afterEach(() => {
  mocks.verify.mockReset()
  mocks.publish.mockReset()
})

describe('pairing verification IPC handler sender lifecycle', () => {
  it('cancels an in-flight verification when the originating window is destroyed', async () => {
    let signal: AbortSignal | undefined
    mocks.verify.mockImplementation(
      (_path: string, _args: unknown, options: { signal?: AbortSignal }) => {
        signal = options.signal
        return abortableVerification()(_path, _args, options)
      }
    )
    const sender = createFakeSender(7)
    const pending = verifyHandler()(
      { sender },
      { ...ARGS, requestId: 'req-destroy', cancelToken: 'tok-destroy' }
    )
    expect(signal?.aborted).toBe(false)
    expect(sender.listenerCount('destroyed')).toBe(1)

    sender.destroy()

    await expect(pending).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
    expect(signal?.aborted).toBe(true)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('cancels immediately when the originating window was already destroyed', async () => {
    let signal: AbortSignal | undefined
    mocks.verify.mockImplementation(
      (_path: string, _args: unknown, options: { signal?: AbortSignal }) => {
        signal = options.signal
        return abortableVerification()(_path, _args, options)
      }
    )
    const sender = createFakeSender(8)
    sender.destroy()
    const result = await verifyHandler()(
      { sender },
      { ...ARGS, requestId: 'req-already-destroyed', cancelToken: 'tok-already-destroyed' }
    )
    expect(result).toMatchObject({ ok: false, kind: 'cancelled' })
    expect(signal?.aborted).toBe(true)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('cancels a request without a renderer token when the originating window is destroyed', async () => {
    let signal: AbortSignal | undefined
    mocks.verify.mockImplementation(
      (_path: string, _args: unknown, options: { signal?: AbortSignal }) => {
        signal = options.signal
        return abortableVerification()(_path, _args, options)
      }
    )
    const sender = createFakeSender(13)
    const pending = verifyHandler()({ sender }, { ...ARGS, requestId: 'req-no-token' })
    expect(signal?.aborted).toBe(false)
    sender.destroy()
    await expect(pending).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
    expect(signal?.aborted).toBe(true)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('lets a committed save finish after the originating window is destroyed', async () => {
    let signal: AbortSignal | undefined
    let onCommit: (() => void) | undefined
    let resolveVerify: (value: unknown) => void = () => {}
    mocks.verify.mockImplementation(
      (_path: string, _args: unknown, options: { signal?: AbortSignal; onCommit?: () => void }) => {
        signal = options.signal
        onCommit = options.onCommit
        return new Promise((resolve) => {
          resolveVerify = resolve
        })
      }
    )
    const sender = createFakeSender(9)
    const pending = verifyHandler()(
      { sender },
      { ...ARGS, requestId: 'req-committed', cancelToken: 'tok-committed' }
    )
    onCommit?.()
    sender.destroy()
    expect(signal?.aborted).toBe(false)

    resolveVerify({ ok: true, environment: { id: 'env-1' }, runtimeStatus: {} })

    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(mocks.publish).toHaveBeenCalledTimes(1)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('requires the matching attempt token to cancel through IPC', async () => {
    let signal: AbortSignal | undefined
    mocks.verify.mockImplementation(
      (_path: string, _args: unknown, options: { signal?: AbortSignal }) => {
        signal = options.signal
        return abortableVerification()(_path, _args, options)
      }
    )
    const sender = createFakeSender(10)
    const pending = verifyHandler()(
      { sender },
      { ...ARGS, requestId: 'req-token', cancelToken: 'tok-right' }
    )
    const cancel = cancelHandler()
    expect(cancel({ sender }, { requestId: 'req-token', cancelToken: 'tok-wrong' })).toBe(
      'not-found'
    )
    expect(cancel({ sender }, { requestId: 'req-token' })).toBe('not-found')
    expect(signal?.aborted).toBe(false)

    expect(cancel({ sender }, { requestId: 'req-token', cancelToken: 'tok-right' })).toBe(
      'cancelled'
    )
    await expect(pending).resolves.toMatchObject({ ok: false, kind: 'cancelled' })
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('removes the destroyed listener when verification fails', async () => {
    mocks.verify.mockRejectedValueOnce(new Error('boom'))
    const sender = createFakeSender(11)
    await expect(
      verifyHandler()({ sender }, { ...ARGS, requestId: 'req-fail', cancelToken: 'tok-fail' })
    ).rejects.toThrow('boom')
    expect(sender.listenerCount('destroyed')).toBe(0)
  })

  it('does not register a destroyed listener without a request id', async () => {
    mocks.verify.mockResolvedValueOnce({ ok: false, kind: 'cancelled', message: 'Cancelled.' })
    const sender = createFakeSender(12)
    await verifyHandler()({ sender }, ARGS)
    expect(sender.listenerCount('destroyed')).toBe(0)
  })
})
