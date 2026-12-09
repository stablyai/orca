import { rmSync } from 'node:fs'
import type net from 'node:net'
import type {
  ComputerActionResult,
  ComputerLaunchAppResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
  ComputerProviderCapabilities,
  ComputerSnapshotResult,
  ComputerWindowCaptureResult
} from '../../../shared/computer/computer-use-runtime-types'
import {
  assertMacOSProviderCapability,
  macOSActionCapabilityKey,
  REQUIRED_MACOS_PROVIDER_PROTOCOL_VERSION,
  type NativeActionMethod,
  type NativeMethod,
  type NativeResponse,
  type PendingNativeRequest,
  writeNativeProviderLine
} from './macos-native-provider-contract'
import { resolveMacOSComputerUseExecutablePath } from './macos-native-provider-paths'
import { MacOSProviderProcessOwner } from './macos-native-provider-process-reaping'
import {
  attachMacOSNativeProviderSocketListeners,
  NativeProviderLineBuffer,
  startMacOSNativeProviderSocket
} from './macos-native-provider-transport'
import { validateComputerProviderActionParams } from '../action-contracts/computer-provider-action-validation'
import { normalizeComputerActionResult } from '../action-contracts/computer-action-verification-normalization'
import { RuntimeClientError } from '../runtime-client-error'

const REQUEST_TIMEOUT_MS = 60_000

export class MacOSNativeProviderClient {
  private socket: net.Socket | null = null
  private readonly providerProcess = new MacOSProviderProcessOwner()
  private socketStartPromise: Promise<net.Socket> | null = null
  private socketPath: string | null = null
  private socketDirectory: string | null = null
  private socketToken: string | null = null
  private nextId = 1
  private pending = new Map<number, PendingNativeRequest>()
  private readonly socketBuffer = new NativeProviderLineBuffer()
  private providerCapabilities: ComputerProviderCapabilities | null = null
  private socketListenerCleanup: (() => void) | null = null
  private socketStartGeneration = 0
  async listApps(): Promise<ComputerListAppsResult> {
    return (await this.call('listApps', {})) as ComputerListAppsResult
  }
  async capabilities(): Promise<ComputerProviderCapabilities> {
    await this.ensureCompatible()
    return this.providerCapabilities!
  }
  async launchApp(params: unknown): Promise<ComputerLaunchAppResult> {
    await this.ensureCapability('apps', 'launch')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper's launchApp reply has this shape; sibling methods cast the same way.
    return (await this.call('launchApp', params)) as ComputerLaunchAppResult
  }
  async listWindows(params: unknown): Promise<ComputerListWindowsResult> {
    await this.ensureCapability('windows', 'list')
    return (await this.call('listWindows', params)) as ComputerListWindowsResult
  }
  async captureWindow(params: unknown): Promise<ComputerWindowCaptureResult> {
    await this.ensureCapability('observation', 'windowCapture')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper's captureWindow reply has this shape; sibling methods cast the same way.
    return (await this.call('captureWindow', params)) as ComputerWindowCaptureResult
  }
  async snapshot(params: unknown): Promise<ComputerSnapshotResult> {
    return (await this.call('getAppState', params)) as ComputerSnapshotResult
  }
  async action(method: NativeActionMethod, params: unknown): Promise<ComputerActionResult> {
    await validateComputerProviderActionParams(
      method,
      params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
    )
    await this.ensureActionSupported(method)
    return normalizeComputerActionResult((await this.call(method, params)) as ComputerActionResult)
  }
  shutdown(): void {
    const socket = this.socket
    const token = this.socketToken
    this.socket = null
    this.socketStartPromise = null
    this.socketStartGeneration++
    this.providerCapabilities = null
    this.socketBuffer.clear()
    this.cleanupActiveSocketListeners()
    if (socket && !socket.destroyed) {
      const id = this.nextId++
      socket.write(`${JSON.stringify({ id, method: 'terminate', params: {}, token })}\n`)
      socket.end()
    }
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(
        new RuntimeClientError('accessibility_error', 'native macOS provider shut down')
      )
      this.pending.delete(id)
    }
    this.releaseHelperGeneration()
  }
  private async call(method: NativeMethod, params: unknown): Promise<unknown> {
    if (method !== 'handshake') {
      await this.ensureCompatible()
    }
    return await this.send(method, params)
  }
  private async send(method: NativeMethod, params: unknown): Promise<unknown> {
    const id = this.nextId++
    const helperExecutablePath = resolveMacOSComputerUseExecutablePath()
    if (!helperExecutablePath) {
      throw new RuntimeClientError('accessibility_error', 'Orca Computer Use.app was not found')
    }
    const transport = await this.ensureSocketStarted(helperExecutablePath)
    const token = this.socketToken
    const line = `${JSON.stringify({ id, method, params, token })}\n`
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.shutdown()
        reject(
          new RuntimeClientError('action_timeout', `native macOS provider ${method} timed out`)
        )
      }, REQUEST_TIMEOUT_MS)

      this.pending.set(id, { resolve, reject, timer })
    })
    // Socket errors, closes and shutdown can reject `result` while the write is still pending;
    // without a handler attached now, that rejection crashes the sidecar. `await result` still sees it.
    result.catch(() => {})
    try {
      await writeNativeProviderLine(transport, line)
    } catch (error) {
      const wrapped = new RuntimeClientError(
        'accessibility_error',
        error instanceof Error ? error.message : String(error)
      )
      const pending = this.pending.get(id)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(id)
      }
      this.invalidateActiveSocket(transport, wrapped)
      throw wrapped
    }
    return await result
  }
  private async ensureCompatible(): Promise<void> {
    if (this.providerCapabilities) {
      return
    }
    const capabilities = await this.readCapabilities()
    if (capabilities.protocolVersion === REQUIRED_MACOS_PROVIDER_PROTOCOL_VERSION) {
      this.providerCapabilities = capabilities
      return
    }
    this.shutdown()
    const restarted = await this.readCapabilities()
    if (restarted.protocolVersion !== REQUIRED_MACOS_PROVIDER_PROTOCOL_VERSION) {
      throw new RuntimeClientError(
        'provider_incompatible',
        `native macOS provider protocol ${restarted.protocolVersion} is incompatible with required protocol ${REQUIRED_MACOS_PROVIDER_PROTOCOL_VERSION}`
      )
    }
    this.providerCapabilities = restarted
  }
  private async readCapabilities(): Promise<ComputerProviderCapabilities> {
    return (await this.send('handshake', {})) as ComputerProviderCapabilities
  }
  private async ensureCapability(
    group: keyof ComputerProviderCapabilities['supports'],
    capability: string
  ): Promise<void> {
    await this.ensureCompatible()
    if (assertMacOSProviderCapability(this.providerCapabilities, group, capability)) {
      return
    }
    throw new RuntimeClientError(
      'unsupported_capability',
      `native macOS provider does not support ${String(group)}.${capability}`
    )
  }
  private async ensureActionSupported(method: NativeActionMethod): Promise<void> {
    await this.ensureCapability('actions', macOSActionCapabilityKey(method))
  }
  private async ensureSocketStarted(helperExecutablePath: string): Promise<net.Socket> {
    if (this.socket && !this.socket.destroyed) {
      return this.socket
    }
    this.cleanupActiveSocketListeners()
    this.socket = null
    if (this.socketStartPromise) {
      return await this.socketStartPromise
    }
    const socketStartPromise = this.startSocket(helperExecutablePath)
    this.socketStartPromise = socketStartPromise
    try {
      return await socketStartPromise
    } finally {
      if (this.socketStartPromise === socketStartPromise) {
        this.socketStartPromise = null
      }
    }
  }
  private async startSocket(helperExecutablePath: string): Promise<net.Socket> {
    const startGeneration = ++this.socketStartGeneration
    const started = await startMacOSNativeProviderSocket({
      helperExecutablePath,
      isCurrent: (socketPath) =>
        this.socketStartGeneration === startGeneration &&
        (this.socketPath === null || this.socketPath === socketPath),
      providerProcess: this.providerProcess
    })
    this.socketDirectory = started.socketDirectory
    this.socketPath = started.socketPath
    this.socketToken = started.socketToken
    const socket = started.socket
    socket.setEncoding('utf8')
    this.socketBuffer.clear()
    this.socketListenerCleanup = attachMacOSNativeProviderSocketListeners(socket, {
      data: (chunk) => this.handleSocketData(socket, chunk),
      close: () => this.handleSocketClose(socket),
      error: (error) => this.handleTransportError(socket, error)
    })
    this.socket = socket
    return socket
  }
  private handleSocketData(socket: net.Socket, chunk: string): void {
    // Ignore stale socket data so it cannot corrupt a replacement's line buffer.
    if (this.socket !== socket) {
      return
    }
    this.socketBuffer.push(chunk, (line) => this.handleLine(line))
  }
  private handleLine(line: string): void {
    let response: NativeResponse
    try {
      response = JSON.parse(line) as NativeResponse
    } catch {
      return
    }
    const pending = this.pending.get(response.id)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(response.id)
    if (response.ok) {
      pending.resolve(response.result)
      return
    }
    pending.reject(new RuntimeClientError(response.error.code, response.error.message))
  }
  private handleSocketClose(socket: net.Socket): void {
    // Ignore a previous socket's late close after a replacement starts.
    if (this.socket !== socket) {
      return
    }
    this.cleanupActiveSocketListeners()
    this.socket = null
    this.socketBuffer.clear()
    this.releaseHelperGeneration()
    this.rejectPending(
      new RuntimeClientError('accessibility_error', 'native macOS helper app connection closed')
    )
  }
  private handleTransportError(socket: net.Socket, error: Error): void {
    this.invalidateActiveSocket(
      socket,
      new RuntimeClientError('accessibility_error', error.message)
    )
  }
  private invalidateActiveSocket(socket: net.Socket, error: RuntimeClientError): void {
    // Late socket/write failures must not tear down a replacement generation.
    if (this.socket !== socket) {
      return
    }
    this.cleanupActiveSocketListeners()
    this.socket = null
    this.socketBuffer.clear()
    if (!socket.destroyed) {
      socket.destroy()
    }
    this.releaseHelperGeneration()
    this.rejectPending(error)
  }
  private releaseHelperGeneration(): void {
    // A wedged helper may never read terminate; also reap its process.
    this.providerProcess.reap()
    if (!this.socketDirectory) {
      return
    }
    rmSync(this.socketDirectory, { recursive: true, force: true })
    this.socketDirectory = null
    this.socketPath = null
  }
  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }
  private cleanupActiveSocketListeners(): void {
    const cleanup = this.socketListenerCleanup
    this.socketListenerCleanup = null
    cleanup?.()
  }
}
