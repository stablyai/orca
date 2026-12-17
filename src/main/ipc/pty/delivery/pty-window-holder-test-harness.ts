import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { stubWriteSettlement } from '../../../providers/testing/settled-pty-write-stub'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { setPtyHostBindings, type PtyIpcSurface } from '../pty-host-bindings'
import { createPtyIpcSession, type PtyIpcSession, type PtyRendererDelivery } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { installPtyWriteIpcHandlers } from '../ipc/write'
import { installPtyResizeVisibilityIpc } from '../ipc/resize-visibility'
import { installPtySerializeBufferIpc } from '../ipc/serialize-buffer'
import { installPtyIpc } from '../register-handlers'
import { setLocalPtyProvider } from '../provider/registry'

let nextWebContentsId = 100

export class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  readonly sent: { channel: string; payload: unknown }[] = []

  isDestroyed = (): boolean => this.destroyed

  send = (channel: string, payload?: unknown): void => {
    this.sent.push({ channel, payload })
  }

  sentOn(channel: string): unknown[] {
    return this.sent.filter((entry) => entry.channel === channel).map((entry) => entry.payload)
  }

  dataChunks(): string[] {
    const chunks: string[] = []
    for (const payload of this.sentOn('pty:data')) {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'data' in payload &&
        typeof payload.data === 'string'
      ) {
        chunks.push(payload.data)
      }
    }
    return chunks
  }
}

export class FakeWindow {
  private readonly _webContents = new FakeWebContents()
  destroyed = false
  focused = true
  visible = true
  minimized = false
  throwWebContentsAfterDestroy = false

  get webContents(): FakeWebContents {
    if (this.destroyed && this.throwWebContentsAfterDestroy) {
      throw new Error('Object has been destroyed')
    }
    return this._webContents
  }

  get rawWebContents(): FakeWebContents {
    return this._webContents
  }

  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  isVisible = (): boolean => this.visible
  isMinimized = (): boolean => this.minimized

  destroy(): void {
    this.destroyed = true
    this._webContents.destroyed = true
    this._webContents.emit('destroyed')
  }

  asDelivery(): PtyRendererDelivery {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements every member of PtyRendererDelivery.
    return this as unknown as PtyRendererDelivery
  }
}

export class FakeIpcSurface implements PtyIpcSurface {
  private readonly handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >()
  private readonly listeners = new Map<
    string,
    ((event: IpcMainEvent, ...args: unknown[]) => void)[]
  >()

  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void {
    this.handlers.set(channel, listener)
  }

  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void {
    const existing = this.listeners.get(channel) ?? []
    existing.push(listener)
    this.listeners.set(channel, existing)
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel)
  }

  removeAllListeners(channel: string): void {
    this.listeners.delete(channel)
  }

  emitFrom(sender: FakeWebContents, channel: string, ...args: unknown[]): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only inspect event.sender.
    const event = { sender: sender as unknown as WebContents } as IpcMainEvent
    for (const listener of this.listeners.get(channel) ?? []) {
      listener(event, ...args)
    }
  }

  invokeFrom(sender: FakeWebContents, channel: string, ...args: unknown[]): unknown {
    const handler = this.handlers.get(channel)
    if (!handler) {
      throw new Error(`No IPC handler registered for ${channel}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only inspect event.sender.
    const event = { sender: sender as unknown as WebContents } as IpcMainInvokeEvent
    return handler(event, ...args)
  }
}

export function createFakeProvider() {
  const writes: { id: string; data: string }[] = []
  const resizes: { id: string; cols: number; rows: number }[] = []
  const acks: { id: string; chars: number }[] = []
  const kills: string[] = []
  const fencedKills: string[] = []
  const backgrounded: { id: string; background: boolean }[] = []
  const paused: string[] = []
  const resumed: string[] = []
  const state = { refuseWrites: false }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests invoke only the provider methods implemented below.
  const provider = {
    hasPty: vi.fn(() => true),
    onData: vi.fn(() => () => {}),
    onExit: vi.fn(() => () => {}),
    write: vi.fn((id: string, data: string) => {
      if (state.refuseWrites) {
        return false
      }
      writes.push({ id, data })
      return true
    }),
    writeWithSettlement: (id: string, data: string) =>
      stubWriteSettlement(provider.write(id, data) !== false),
    resize: vi.fn((id: string, cols: number, rows: number) => {
      resizes.push({ id, cols, rows })
    }),
    acknowledgeDataEvent: vi.fn((id: string, chars: number) => {
      acks.push({ id, chars })
    }),
    setPtyBackgrounded: vi.fn((id: string, background: boolean) => {
      backgrounded.push({ id, background })
    }),
    pauseProducer: vi.fn((id: string) => {
      paused.push(id)
    }),
    resumeProducer: vi.fn((id: string) => {
      resumed.push(id)
    }),
    shutdown: vi.fn(async (id: string) => {
      kills.push(id)
    }),
    killFenced: vi.fn(async (req: { id: string }) => {
      fencedKills.push(req.id)
      return { outcome: 'ended' as const }
    }),
    sendSignal: vi.fn(async () => {}),
    clearBuffer: vi.fn(async () => {}),
    resetInputModes: vi.fn(async () => {})
  } as unknown as IPtyProvider
  return {
    provider,
    writes,
    resizes,
    acks,
    kills,
    fencedKills,
    backgrounded,
    paused,
    resumed,
    state
  }
}

export function fakeInvokeEvent(sender: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only inspect event.sender.
  return { sender: sender as unknown as WebContents } as IpcMainInvokeEvent
}

export const driveWrite = (id: string, data: string) => ({
  id,
  data,
  inputKind: 'driving' as const
})

export function setupHarness(
  fullTrustWindows: FakeWindow[] = [],
  options?: { runtime?: OrcaRuntimeService }
) {
  const ipc = new FakeIpcSurface()
  const main = new FakeWindow()
  const knownFullTrust = new Map<number, FakeWindow>([[main.webContents.id, main]])
  for (const win of fullTrustWindows) {
    knownFullTrust.set(win.webContents.id, win)
  }
  setPtyHostBindings({
    ipc,
    resolveFullTrustWindowOfSender: (sender) => {
      const found = knownFullTrust.get(sender.id)
      return found && !found.isDestroyed() ? found.asDelivery() : null
    }
  })

  const fakeProvider = createFakeProvider()
  setLocalPtyProvider(fakeProvider.provider)

  const session: PtyIpcSession = createPtyIpcSession({
    mainWindow: main.asDelivery(),
    runtime: options?.runtime
  })
  wirePtyIpcSession(session)
  installPtyWriteIpcHandlers({
    ptyWindowHolders: session.ptyWindowHolders,
    pendingHeldInputWriteByPty: session.pendingHeldInputWriteByPty,
    runtime: options?.runtime
  })
  installPtyResizeVisibilityIpc(session)
  installPtySerializeBufferIpc(session)

  return { ipc, main, session, fakeProvider, knownFullTrust }
}

export function setupInstalledPtyHarness(windows: FakeWindow[]) {
  const ipc = new FakeIpcSurface()
  const knownFullTrust = new Map<number, FakeWindow>(
    windows.map((win) => [win.webContents.id, win])
  )
  setPtyHostBindings({
    ipc,
    resolveFullTrustWindowOfSender: (sender) => {
      const found = knownFullTrust.get(sender.id)
      return found && !found.isDestroyed() ? found.asDelivery() : null
    }
  })
  const fakeProvider = createFakeProvider()
  setLocalPtyProvider(fakeProvider.provider)
  const session = installPtyIpc()
  return { ipc, session, fakeProvider }
}
