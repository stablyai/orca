import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-document-ipc'
import { documentParams, isValidDocumentIdentity } from './backend-document-ipc'
import { BACKEND_DOCUMENT_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import {
  demuxBackendPort,
  isDirectMethod,
  allowsTerminalChannel,
  type BackendStreamFrame
} from '#shared/backend/backend-terminal-port-contract'
import {
  BackendDocumentAdmissionSchema,
  type BackendDocumentRetirement,
  type BackendDocumentBinding
} from '#shared/backend/backend-service-contract'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcOptions
} from '#shared/backend/backend-port-rpc'

export type BackendDocumentOperation = (
  binding: BackendDocumentBinding,
  method: string,
  params: unknown,
  signal: AbortSignal,
  ports?: Electron.MessagePortMain[]
) => Promise<unknown>

export type BackendDocumentDirect = {
  onAdmit?(binding: BackendDocumentBinding, send: (frame: BackendStreamFrame) => boolean): void
  closeRetired?(documentId: string): void
  invoke: BackendDocumentOperation
  onRetire?(binding: BackendDocumentBinding, reason: BackendDocumentRetirement['reason']): void
  onStream(binding: BackendDocumentBinding, frame: BackendStreamFrame): void
}

const DEFAULT_DOCUMENT_DRAIN_TIMEOUT_MS = 5_000

type PeerEntry = {
  binding: BackendDocumentBinding
  peer: BackendPortRpc
  transport: ReturnType<typeof demuxBackendPort>
  runtime: boolean
  retired: boolean
  portClosed: boolean
  closedNotified: boolean
  reason?: BackendDocumentRetirement['reason']
  inFlight: Set<Promise<unknown>>
  drainTimer?: ReturnType<typeof setTimeout>
  drained?: Promise<void>
  resolveDrained?: () => void
}

/** Ports main admitted for this incarnation, keyed by the document id main minted. */
export class BackendDocumentPeers {
  private readonly peers = new Map<string, PeerEntry>()
  private readonly draining = new Map<string, PeerEntry>()

  constructor(
    private readonly incarnation: string,
    private readonly serve: BackendDocumentOperation,
    private readonly rpcOptions?: BackendPortRpcOptions,
    private readonly direct?: BackendDocumentDirect,
    private readonly drainTimeoutMs = DEFAULT_DOCUMENT_DRAIN_TIMEOUT_MS
  ) {}

  get size(): number {
    return this.peers.size
  }

  get drainingSize(): number {
    return this.draining.size
  }

  has(documentId: string): boolean {
    return this.peers.has(documentId)
  }

  admit(message: unknown, port: BackendPort, runtime = false): boolean {
    const admission = BackendDocumentAdmissionSchema.safeParse(message)
    if (!admission.success || admission.data.incarnation !== this.incarnation) {
      port.close()
      return false
    }
    const binding: BackendDocumentBinding = {
      ...admission.data.document,
      incarnation: this.incarnation
    }
    if (
      this.peers.has(binding.id) ||
      this.draining.has(binding.id) ||
      !isValidDocumentIdentity(binding)
    ) {
      port.close()
      return false
    }
    let entry!: PeerEntry
    const transport = demuxBackendPort(
      port,
      'toBackend',
      (frame) => {
        if (!runtime || !this.direct || !allowsTerminalChannel(binding, frame.c)) {
          return false
        }
        if (entry.retired) {
          return true
        }
        peer.notePeerActivity()
        this.direct.onStream(binding, frame)
        return true
      },
      () => peer.close()
    )
    const peer = new BackendPortRpc(
      transport,
      this.incarnation,
      async (method, params, signal, _connection, ports) => {
        const speechPort =
          runtime &&
          binding.trust === 'full' &&
          method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD &&
          typeof params === 'object' &&
          params !== null &&
          'channel' in params &&
          (params.channel === 'speech:startDictation' || params.channel === 'speech:replaceAudio')
        if ((ports?.length ?? 0) !== (speechPort ? 1 : 0) || (speechPort && entry.retired)) {
          throw new Error('Invalid document port transfer')
        }
        const run = async (): Promise<unknown> => {
          if (
            runtime &&
            this.direct &&
            isDirectMethod(method) &&
            allowsTerminalChannel(binding, method)
          ) {
            return this.direct.invoke(binding, method, params, signal)
          }
          return this.serve(
            binding,
            method,
            documentParams(binding, runtime, method, params),
            signal,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the Electron document adapter supplies native message ports.
            ports as Electron.MessagePortMain[] | undefined
          )
        }
        const pending = run()
        entry.inFlight.add(pending)
        try {
          return await pending
        } finally {
          entry.inFlight.delete(pending)
          this.checkDrained(entry)
        }
      },
      () => {
        entry.portClosed = true
        if (this.peers.get(binding.id) === entry) {
          this.peers.delete(binding.id)
          entry.retired = true
          // Losing the document port alone does not establish that the window closed.
          entry.reason ??= 'replaced'
          entry.closedNotified = entry.reason === 'closed'
          if (runtime) {
            this.direct?.onRetire?.(binding, entry.reason)
            if (entry.inFlight.size > 0) {
              this.enterDrain(entry)
            }
          }
          return
        }
        this.checkDrained(entry)
      },
      undefined,
      runtime ? { limits: BACKEND_DOCUMENT_RPC_LIMITS, ...this.rpcOptions } : this.rpcOptions
    )
    entry = {
      binding,
      peer,
      transport,
      runtime,
      retired: false,
      portClosed: false,
      closedNotified: false,
      inFlight: new Set()
    }
    this.peers.set(binding.id, entry)
    if (runtime) {
      this.direct?.onAdmit?.(binding, (frame) => this.sendStream(binding, frame))
    }
    return true
  }

  sendStream(binding: BackendDocumentBinding, frame: BackendStreamFrame): boolean {
    const current = this.peers.get(binding.id)
    if (
      !current?.runtime ||
      current.binding !== binding ||
      !allowsTerminalChannel(binding, frame.c)
    ) {
      return false
    }
    return current.transport.sendStream(frame)
  }

  retire(documentId: string, reason: BackendDocumentRetirement['reason']): void {
    const current = this.peers.get(documentId)
    if (current) {
      this.peers.delete(documentId)
      current.retired = true
      current.reason ??= reason
      current.closedNotified = current.reason === 'closed'
      if (!current.runtime) {
        current.peer.close()
        return
      }
      this.direct?.onRetire?.(current.binding, current.reason)
      // Keep reading already-posted requests until the remote port closes itself or the drain timeout fires.
      this.enterDrain(current)
      return
    }
    const draining = this.draining.get(documentId)
    if (draining) {
      if (reason === 'closed' && !draining.closedNotified) {
        draining.closedNotified = true
        draining.reason = 'closed'
        this.direct?.closeRetired?.(documentId)
      }
      return
    }
    if (reason === 'closed') {
      this.direct?.closeRetired?.(documentId)
    }
  }

  closeAll(): void {
    for (const id of Array.from(this.peers.keys())) {
      this.retire(id, 'closed')
    }
  }

  async drainAll(deadlineMs: number): Promise<void> {
    this.closeAll()
    if (this.draining.size === 0) {
      return
    }
    const pending = Array.from(this.draining.values(), (entry) => entry.drained).filter(
      (promise): promise is Promise<void> => promise !== undefined
    )
    if (pending.length === 0) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deadlineMs)
      timer.unref?.()
    })
    try {
      await Promise.race([Promise.allSettled(pending).then(() => {}), deadline])
    } finally {
      clearTimeout(timer)
      for (const entry of Array.from(this.draining.values())) {
        this.forceFinishDrain(entry)
      }
    }
  }

  private enterDrain(entry: PeerEntry): void {
    if (this.draining.has(entry.binding.id)) {
      return
    }
    if (entry.portClosed && entry.inFlight.size === 0) {
      return
    }
    let resolveDrained!: () => void
    entry.drained = new Promise<void>((resolve) => {
      resolveDrained = resolve
    })
    entry.resolveDrained = resolveDrained
    entry.drainTimer = setTimeout(() => {
      this.forceFinishDrain(entry)
    }, this.drainTimeoutMs)
    entry.drainTimer.unref?.()
    this.draining.set(entry.binding.id, entry)
  }

  private checkDrained(entry: PeerEntry): void {
    if (
      this.draining.get(entry.binding.id) !== entry ||
      !entry.portClosed ||
      entry.inFlight.size > 0
    ) {
      return
    }
    this.finishDrain(entry)
  }

  private finishDrain(entry: PeerEntry): void {
    clearTimeout(entry.drainTimer)
    entry.drainTimer = undefined
    this.draining.delete(entry.binding.id)
    const resolve = entry.resolveDrained
    entry.resolveDrained = undefined
    resolve?.()
  }

  private forceFinishDrain(entry: PeerEntry): void {
    this.finishDrain(entry)
    entry.peer.close()
  }
}
