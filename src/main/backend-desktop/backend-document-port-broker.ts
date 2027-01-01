import {
  MessageChannelMain,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type UtilityProcess,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { randomUUID } from 'node:crypto'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_PORT_DELIVERY,
  type BackendConnectionPurpose,
  type BackendDocumentAdmission,
  type BackendDocumentRetirement,
  type BackendPortDelivery
} from '#shared/backend/backend-service-contract'
import { admitBackendPortRequest } from './backend-desktop-capabilities'

type RetirementReason = BackendDocumentRetirement['reason']
type Identity = Omit<BackendDocumentAdmission['document'], 'id'>
export type BackendDocument = {
  contents: WebContents
  frame: WebFrameMain
  frameToken: string | null
  token: string
  id: string
  terminalAdmitted?: boolean
  identity: Identity
  retired: AbortController
  isCurrent(): boolean
  retire(reason?: RetirementReason): void
}

export type BackendPortChannelFactory = () => {
  port1: MessagePortMain
  port2: MessagePortMain
}

function readFrameToken(frame: { readonly frameToken?: string } | null | undefined): string | null {
  try {
    return typeof frame?.frameToken === 'string' && frame.frameToken.length > 0
      ? frame.frameToken
      : null
  } catch {
    return null
  }
}

export type BackendDocumentPortBrokerDeps = {
  isDesiredRunning: () => boolean
  tracksTerminalWindows?: boolean
  onActivity: () => void
  openDocument?: (sender: WebContents) => Promise<string>
  onDocumentRetired: (documentId: string, reason: RetirementReason) => void
  untilBack?: (signal: AbortSignal) => Promise<void> | null
  acquireReady: (purpose: BackendConnectionPurpose) => {
    ready: Promise<void> | null
    child: UtilityProcess | null
  }
  getCurrentChild: () => UtilityProcess | null
  getIncarnation: () => string | undefined
  admitRequest?: typeof admitBackendPortRequest
  createMessageChannel?: BackendPortChannelFactory
  listBroadcastTargets?: () => WebContents[]
}

/**
 * Main-process per-document MessagePort broker: validates trusted documents, pins each to its
 * frame token, transfers paired ports between the document and backend, and retires stale peers.
 */
export class BackendDocumentPortBroker {
  private readonly documents = new Map<number, BackendDocument>()
  private readonly closeObservers = new Map<number, (closed: boolean) => void>()
  private readonly admitRequest: typeof admitBackendPortRequest
  private readonly createMessageChannel: BackendPortChannelFactory

  constructor(private readonly deps: BackendDocumentPortBrokerDeps) {
    this.admitRequest = deps.admitRequest ?? admitBackendPortRequest
    this.createMessageChannel = deps.createMessageChannel ?? (() => new MessageChannelMain())
  }

  get size(): number {
    return this.documents.size
  }

  has(contentsId: number): boolean {
    return this.documents.has(contentsId)
  }

  retireContents(contentsId: number, reason?: RetirementReason): void {
    const current = this.documents.get(contentsId)
    if (current) {
      current.retire(reason)
    } else if (reason === 'closed') {
      this.closeObservers.get(contentsId)?.(true)
    }
  }

  retireAll(): void {
    for (const document of Array.from(this.documents.values())) {
      document.retire('closed')
    }
    for (const finish of this.closeObservers.values()) {
      finish(true)
    }
  }

  notifyConnectionChanged(connected: boolean, unavailable = false): void {
    const notifiedIds = new Set<number>()
    for (const document of Array.from(this.documents.values())) {
      if (!document.isCurrent()) {
        document.retire()
        continue
      }
      try {
        document.frame.postMessage(BACKEND_CONNECTION_CHANGED, { connected, unavailable })
        notifiedIds.add(document.contents.id)
      } catch {
        document.retire()
      }
    }
    if (!this.deps.listBroadcastTargets) {
      return
    }
    for (const contents of this.deps.listBroadcastTargets()) {
      if (notifiedIds.has(contents.id) || contents.isDestroyed()) {
        continue
      }
      try {
        contents.mainFrame?.postMessage(BACKEND_CONNECTION_CHANGED, { connected, unavailable })
        notifiedIds.add(contents.id)
      } catch {
        // Ignore windows whose main frame is not yet ready or was disposed mid-broadcast.
      }
    }
  }

  async handlePortRequest(
    event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
    token: unknown,
    purpose: unknown
  ): Promise<string> {
    const admitted = this.admitRequest(event, token, purpose)
    const { sender, senderFrame, role, kind, windowId, webContentsId, windowKey, trust } = admitted
    this.deps.onActivity()
    const document = this.trackDocument(sender, senderFrame, {
      token: admitted.token,
      identity: { role, kind, windowId, webContentsId, windowKey, trust },
      isRegistered: admitted.isRegistered
    })
    if (!this.deps.isDesiredRunning()) {
      document.retire()
      throw new Error('Orca is shutting down.')
    }
    const back = this.deps.untilBack?.(document.retired.signal)
    if (back) {
      await back
    }
    const { ready, child } = this.deps.acquireReady(admitted.purpose)
    if (!ready) {
      throw new Error('Usage is unavailable. Try refreshing the usage view.')
    }
    const [documentId] = await Promise.all([this.deps.openDocument?.(sender), ready])
    document.identity.documentId = documentId
    const incarnation = this.deps.getIncarnation()
    if (
      this.documents.get(sender.id) !== document ||
      !this.deps.isDesiredRunning() ||
      !child ||
      this.deps.getCurrentChild() !== child ||
      !incarnation ||
      !document.isCurrent()
    ) {
      if (this.documents.get(sender.id) === document && !document.isCurrent()) {
        document.retire()
      }
      throw new Error('The document was replaced before Orca connected.')
    }
    this.deliverPort(child, document, incarnation)
    return document.token
  }

  private trackDocument(
    contents: WebContents,
    frame: WebFrameMain,
    admission: { token: string; identity: Identity; isRegistered(): boolean }
  ): BackendDocument {
    this.documents.get(contents.id)?.retire()
    const frameToken = readFrameToken(frame)
    const isCurrent = (): boolean => {
      if (contents.isDestroyed() || contents.mainFrame !== frame || !admission.isRegistered()) {
        return false
      }
      if (frameToken !== null) {
        return readFrameToken(contents.mainFrame) === frameToken
      }
      return true
    }
    const document: BackendDocument = {
      contents,
      frame,
      frameToken,
      ...admission,
      id: randomUUID(),
      retired: new AbortController(),
      isCurrent,
      retire: () => {}
    }
    const replaced = (): void => retire('replaced')
    const closed = (): void => retire('closed')
    const retire = (
      reason: RetirementReason = contents.isDestroyed() ? 'closed' : 'replaced'
    ): void => {
      if (this.documents.get(contents.id) !== document) {
        return
      }
      this.documents.delete(contents.id)
      document.retired.abort()
      contents.off('did-frame-navigate', onFrameNavigate)
      contents.off('did-navigate', replaced)
      contents.off('did-fail-load', onReplacementCheck)
      contents.off('dom-ready', onReplacementCheck)
      contents.off('render-process-gone', replaced)
      contents.off('destroyed', closed)
      if (reason === 'replaced' && document.terminalAdmitted) {
        this.observeWindowClose(document)
      }
      this.deps.onDocumentRetired(document.id, reason)
    }
    const onFrameNavigate = (
      _event: unknown,
      _url: string,
      _httpCode: number,
      _httpStatus: string,
      mainFrame: boolean
    ): void => {
      if (mainFrame) {
        retire()
      }
    }
    const onReplacementCheck = (): void => {
      if (!isCurrent()) {
        retire()
      }
    }
    document.retire = retire
    this.documents.set(contents.id, document)
    contents.on('did-frame-navigate', onFrameNavigate)
    contents.on('did-navigate', replaced)
    contents.on('did-fail-load', onReplacementCheck)
    contents.on('dom-ready', onReplacementCheck)
    contents.on('render-process-gone', replaced)
    contents.once('destroyed', closed)
    return document
  }

  // An admitted window can close after a crash, before a replacement document connects.
  private observeWindowClose({ contents, id }: BackendDocument): void {
    const closed = (): void => finish(true)
    const finish = (notify: boolean): void => {
      contents.off('destroyed', closed)
      this.closeObservers.delete(contents.id)
      if (notify) {
        this.deps.onDocumentRetired(id, 'closed')
      }
    }
    this.closeObservers.set(contents.id, finish)
    contents.once('destroyed', closed)
  }

  private deliverPort(
    child: Pick<UtilityProcess, 'postMessage'>,
    document: BackendDocument,
    incarnation: string
  ): void {
    const { port1, port2 } = this.createMessageChannel()
    const admission: BackendDocumentAdmission = {
      type: 'client',
      incarnation,
      document: { id: document.id, ...document.identity }
    }
    try {
      child.postMessage(admission, [port1])
    } catch (error) {
      port1.close()
      port2.close()
      document.retire()
      throw error
    }
    if (this.deps.tracksTerminalWindows && document.identity.trust === 'full') {
      document.terminalAdmitted = true
      this.closeObservers.get(document.contents.id)?.(false)
    }
    const delivery: BackendPortDelivery = { token: document.token, incarnation }
    try {
      document.frame.postMessage(BACKEND_PORT_DELIVERY, delivery, [port2])
    } catch (error) {
      port2.close()
      document.retire()
      throw error
    }
  }
}
