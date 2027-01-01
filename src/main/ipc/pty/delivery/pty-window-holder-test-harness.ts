import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  setPtyHostBindings,
  type PtyIpcEvent,
  type PtyIpcSurface,
  type PtyRendererDelivery
} from '../../../runtime/terminal/pty/pty-host-bindings'
import { createPtyIpcSession, type PtyIpcSession } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { installPtyWriteIpcHandlers } from '../ipc/write'
import { installPtyResizeVisibilityIpc } from '../ipc/resize-visibility'
import { installPtySerializeBufferIpc } from '../ipc/serialize-buffer'
import { disposePtyIpc, installPtyIpc } from '../register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { ptyOwnership } from '../../../providers/pty/ownership-state'
import { disposeActivePtyWindowHolders } from './pty-window-holder'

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
    return this
  }
}

export class FakeIpcSurface implements PtyIpcSurface {
  private readonly handlers = new Map<string, (event: PtyIpcEvent, ...args: unknown[]) => unknown>()
  private readonly listeners = new Map<
    string,
    ((event: PtyIpcEvent, ...args: unknown[]) => void)[]
  >()

  handle(channel: string, listener: (event: PtyIpcEvent, ...args: unknown[]) => unknown): void {
    this.handlers.set(channel, listener)
  }

  on(channel: string, listener: (event: PtyIpcEvent, ...args: unknown[]) => void): void {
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
    for (const listener of this.listeners.get(channel) ?? []) {
      listener({ sender }, ...args)
    }
  }

  invokeFrom(sender: FakeWebContents, channel: string, ...args: unknown[]): unknown {
    const handler = this.handlers.get(channel)
    if (!handler) {
      throw new Error(`No IPC handler registered for ${channel}`)
    }
    return handler({ sender }, ...args)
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
    writeWithSettlement: vi.fn((id: string, data: string) => {
      if (state.refuseWrites) {
        return { outcome: 'refused' as const, reason: 'not_found' as const }
      }
      writes.push({ id, data })
      return { outcome: 'accepted' as const }
    }),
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

export function fakeInvokeEvent(sender: FakeWebContents): PtyIpcEvent {
  return { sender }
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

export function setupDriverWriteHarness(ptyId: string, initial: 'desktop' | 'mobile' = 'mobile') {
  const prevProvider = getLocalPtyProvider()
  let driver = initial
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stub implements only the terminal input hooks used by writePtyInput.
  const runtime = {
    parts: {
      records: { ptysById: new Map(), terminalRunFacts: { recordInput: () => {} } },
      agents: { claimStartupDialogChoice: () => true },
      output: { observeClaudeTerminalEvidence: () => {} },
      views: { getDriver: () => ({ kind: driver }), noteRemoteDesktopHostInput: () => {} }
    }
  } as unknown as OrcaRuntimeService
  const harness = setupHarness([], { runtime })
  ptyOwnership.set(ptyId, LOCAL_EXECUTION_HOST_ID)
  const admission = {
    type: 'client' as const,
    incarnation: 'one',
    document: {
      id: crypto.randomUUID(),
      role: 'main' as const,
      kind: 'main' as const,
      windowId: 1,
      webContentsId: 1,
      windowKey: 'main',
      trust: 'full' as const
    }
  }
  return {
    ...harness,
    admission,
    setDriver: (next: 'desktop' | 'mobile') => {
      driver = next
    },
    cleanup: () => {
      disposePtyIpc()
      disposeActivePtyWindowHolders()
      ptyOwnership.delete(ptyId)
      setLocalPtyProvider(prevProvider)
      setPtyHostBindings({})
    }
  }
}
