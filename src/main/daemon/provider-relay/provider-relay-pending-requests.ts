import { isPlainRecord } from '#shared/validation/plain-record'
import { ProviderRelayAnsweredRequests } from './provider-relay-answered-requests'
import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayKeptState } from './provider-relay-kept-state'
import * as lineGate from './provider-relay-pending-line-gate'
import { parseObject, ProviderRelayStartApprovals } from './provider-relay-start-approvals'

type JsonObject = Record<string, unknown>

/** Past these the agent's output pauses until answers come in; a held request is never dropped. */
const MAX_PENDING_REQUESTS = 256
const MAX_PENDING_CHARS = 8 * 1024 * 1024

/** A client line longer than this is forwarded but not classified, so it can't grow without bound. */
const MAX_CLIENT_LINE_CHARS = 256 * 1024 * 1024

/** A held request and the record it was when its answer was seen. */
type AnsweredRequest = { key: string; record: ProviderRelayRecord }

/**
 * Agent→client requests still unanswered (JSON-RPC server requests, Claude `control_request`s),
 * kept apart from the spool so an ack of the spool never loses an approval the user still owes.
 * Lines are only parsed when a cheap substring test says they can be a request or its answer.
 */
export class ProviderRelayPendingRequests {
  private readonly pending: Map<string, ProviderRelayRecord>
  private pendingChars: number
  private readonly extensionUiKeys: Set<string>
  private extensionUiChars: number
  private initializeKey: string | null
  private clientLinePartial: string
  private skippingClientLine: boolean
  maxClientRequestId: number | null
  initializeResult: string | null
  /** Client request methods that are work until answered (a root turn no agent line opens). */
  workMethods: ReadonlySet<string>
  /** Those requests still unanswered, by id. */
  readonly working: Set<string>
  /** Session state kept for the next attach, as `relaySpawn` named it. */
  readonly kept: ProviderRelayKeptState
  /** Held requests whose answer from the app is being written. */
  private readonly writing: Map<string, ProviderRelayRecord>
  /** Writes a line to the agent while no app is attached; false while one is. */
  toAgent: ((line: string) => boolean) | null
  /** Spooled requests already answered, resolved or replaced, so a replay never asks again. */
  readonly answered: ProviderRelayAnsweredRequests
  private readonly starts: ProviderRelayStartApprovals

  constructor(ackedSeq: () => number = () => 0) {
    this.pending = new Map()
    this.pendingChars = 0
    this.extensionUiKeys = new Set()
    this.extensionUiChars = 0
    this.initializeKey = null
    this.clientLinePartial = ''
    this.skippingClientLine = false
    this.maxClientRequestId = null
    this.initializeResult = null
    this.workMethods = new Set()
    this.working = new Set()
    this.kept = new ProviderRelayKeptState()
    this.writing = new Map()
    this.toAgent = null
    this.answered = new ProviderRelayAnsweredRequests(ackedSeq)
    this.starts = new ProviderRelayStartApprovals()
  }

  get size(): number {
    return this.pending.size
  }

  setStartMethods(methods: readonly string[]): void {
    this.starts.setMethods(methods, this.pending)
  }

  /** True while a waiting request asks to start this item: it hasn't started running. */
  awaitingStart(itemId: string): boolean {
    return this.starts.awaits(itemId)
  }

  /** Insertion order is seq order: a re-sent id is removed before it is added again. */
  records(): ProviderRelayRecord[] {
    return [...this.pending.values()]
  }

  clear(): void {
    this.working.clear()
    this.pending.clear()
    this.writing.clear()
    this.starts.clear()
    this.pendingChars = 0
    this.extensionUiKeys.clear()
    this.extensionUiChars = 0
  }

  /** Answers a request the keep spec gives a fixed reply, while no app is attached to. */
  private answerItself(method: string, id: unknown): boolean {
    const result = this.kept.reply(method)
    const line = `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`
    return result !== undefined && this.toAgent?.(line) === true
  }

  private hold(key: string, record: ProviderRelayRecord, method?: string, params?: unknown): void {
    // Re-sent under its id: an answer once being written (maybe failed) is not this one's.
    this.writing.delete(key)
    this.release(key)
    this.pending.set(key, record)
    this.pendingChars += record.line.length
    if (lineGate.isExtensionUiKey(key)) {
      this.extensionUiKeys.add(key)
      this.extensionUiChars += record.line.length
    }
    if (method !== undefined) {
      this.starts.hold(key, method, params)
    }
  }

  /** The agent is owed this many answers that it should wait for before saying more. */
  get full(): boolean {
    // Kept lines enforce their own cap in ProviderRelayKeptState; counting them here would pause stdout forever on shared servers.
    return this.pending.size >= MAX_PENDING_REQUESTS || this.pendingChars >= MAX_PENDING_CHARS
  }

  private release(key: string): void {
    const held = this.pending.get(key)
    if (held) {
      this.pending.delete(key)
      this.pendingChars -= held.line.length
      if (lineGate.isExtensionUiKey(key)) {
        this.extensionUiKeys.delete(key)
        this.extensionUiChars -= held.line.length
      }
      this.answered.add(held.seq)
    }
    this.starts.release(key)
  }

  private holdExtensionUiDialog(key: string, record: ProviderRelayRecord): void {
    this.writing.delete(key)
    this.release(key)
    if (record.line.length > lineGate.MAX_EXTENSION_UI_CHARS) {
      return
    }
    lineGate.pruneExtensionUiDialogs(
      this.extensionUiKeys,
      () =>
        this.extensionUiKeys.size >= lineGate.MAX_EXTENSION_UI_DIALOGS ||
        this.extensionUiChars + record.line.length > lineGate.MAX_EXTENSION_UI_CHARS,
      (oldest) => {
        const writing = this.writing.delete(oldest)
        this.release(oldest)
        if (!writing) {
          this.toAgent?.(
            `{"type":"extension_ui_response","id":${oldest.slice(2)},"cancelled":true}\n`
          )
        }
      }
    )
    this.hold(key, record)
  }

  private releaseExtensionUiDialogs(): void {
    for (const key of this.extensionUiKeys) {
      this.writing.delete(key)
      this.release(key)
    }
  }

  /**
   * Lines that may be a request, a cancel, a resolution or the awaited initialize answer are parsed
   * once and classified from the parsed object, so a malformed or duplicate-keyed line is read
   * exactly as the client will read it.
   */
  observeAgentLine(record: ProviderRelayRecord): void {
    this.kept.observeAgentLine(record)
    if (!this.mayClassify(record.line)) {
      return
    }
    const message = parseObject(record.line)
    if (!message) {
      return
    }
    const { method, type } = message
    if (type === 'extension_ui_request') {
      if (typeof method === 'string' && !lineGate.EXTENSION_UI_DECORATIONS.has(method)) {
        const key = lineGate.extensionUiId(message.id)
        if (key) {
          this.holdExtensionUiDialog(key, record)
        }
      }
      return
    }
    if (type === 'agent_end') {
      this.releaseExtensionUiDialogs()
      return
    }
    if (method === lineGate.RESOLVED_METHOD) {
      const key = isPlainRecord(message.params) ? lineGate.rpcId(message.params.requestId) : null
      if (key) {
        this.release(key)
      }
    } else if (typeof method === 'string') {
      const key = lineGate.rpcId(message.id)
      if (key && this.answerItself(method, message.id)) {
        // Answered already, so a replay never asks the app again.
        this.answered.add(record.seq)
      } else if (key) {
        this.hold(key, record, method, message.params)
      }
    } else if (type === 'control_request' || type === 'control_cancel_request') {
      const key = lineGate.controlId(message.request_id)
      if (key && type === 'control_request') {
        this.hold(key, record)
      } else if (key) {
        this.release(key)
      }
    } else {
      const key = this.responseKey(message)
      if (this.awaitingInitialize && key === this.initializeKey) {
        this.initializeResult = record.line
      }
      if (key) {
        this.working.delete(key)
        const sid =
          isPlainRecord(message.result) && typeof message.result.sessionId === 'string'
            ? message.result.sessionId || undefined
            : undefined
        this.kept.observeAnswer(key, 'result' in message, record, sid)
      }
    }
  }

  /** An answer this table waits for: the first initialize's, or a work request's. */
  private get awaitingAnswer(): boolean {
    return this.awaitingInitialize || this.working.size > 0 || this.kept.awaiting
  }

  private get awaitingInitialize(): boolean {
    return this.initializeKey !== null && this.initializeResult === null
  }

  /** False for a line the envelope alone shows is none of those, which is nearly every line. */
  private mayClassify(line: string): boolean {
    return lineGate.mayClassifyAgentLine(
      line,
      this.awaitingAnswer,
      this.awaitingInitialize,
      this.extensionUiKeys.size > 0
    )
  }

  /**
   * Client writes may split or join lines; only complete lines are classified. Returns the held
   * requests this data answers; the owner releases them once the data has reached the agent.
   */
  observeClientData(data: string): AnsweredRequest[] {
    const answered: AnsweredRequest[] = []
    let start = 0
    let newline = data.indexOf('\n')
    while (newline !== -1) {
      if (!this.skippingClientLine) {
        const key = this.observeClientLine(this.clientLinePartial + data.slice(start, newline))
        const record = key ? this.pending.get(key) : undefined
        if (key && record) {
          answered.push({ key, record })
          this.writing.set(key, record)
        }
      }
      this.clientLinePartial = ''
      this.skippingClientLine = false
      start = newline + 1
      newline = data.indexOf('\n', start)
    }
    if (start < data.length && !this.skippingClientLine) {
      this.clientLinePartial += data.slice(start)
      if (this.clientLinePartial.length > MAX_CLIENT_LINE_CHARS) {
        this.clientLinePartial = ''
        this.skippingClientLine = true
      }
    }
    return answered
  }

  /** Once no app is attached: an app's cut-off line is ended (for the agent and for this table),
   *  and held requests with a fixed reply are answered, but not one whose answer from the app is
   *  still being written. */
  answerHeld(): void {
    this.clientLinePartial = ''
    this.skippingClientLine = false
    this.toAgent?.('')
    if (this.pending.size === 0) {
      return
    }
    const methods = this.kept.replyMethods
    if (methods.length === 0) {
      return
    }
    for (const [key, record] of this.pending) {
      if (lineGate.isExtensionUiKey(key)) {
        continue
      }
      let named = false
      for (const method of methods) {
        if (record.line.includes(method) || record.line.includes(method.replaceAll('/', '\\/'))) {
          named = true
          break
        }
      }
      const message = named && !this.writing.has(key) ? parseObject(record.line) : null
      if (
        message &&
        typeof message.method === 'string' &&
        this.answerItself(message.method, message.id)
      ) {
        this.release(key)
      }
    }
  }

  /** The answers reached the agent's stdin; a request re-sent under the same id since then stays held. */
  releaseAnswered(answered: AnsweredRequest[]): void {
    for (const { key, record } of answered) {
      if (this.writing.get(key) === record) {
        this.writing.delete(key)
      }
      if (this.pending.get(key) === record) {
        this.release(key)
      }
    }
  }

  private observeClientLine(line: string): string | null {
    if (!lineGate.mayCarryKey(line)) {
      return null
    }
    const message = parseObject(line)
    if (!message) {
      return null
    }
    if (message.type === 'extension_ui_response') {
      return lineGate.extensionUiId(message.id)
    }
    if (typeof message.method === 'string') {
      if (typeof message.id === 'number' && Number.isSafeInteger(message.id)) {
        this.maxClientRequestId = Math.max(this.maxClientRequestId ?? message.id, message.id)
      }
      const id = lineGate.rpcId(message.id)
      if (id && this.workMethods.has(message.method) && this.working.size < MAX_PENDING_REQUESTS) {
        this.working.add(id)
      }
      if (message.method === 'initialize' && this.initializeKey === null) {
        this.initializeKey = lineGate.rpcId(message.id)
      }
      const sid =
        isPlainRecord(message.params) && typeof message.params.sessionId === 'string'
          ? message.params.sessionId || undefined
          : undefined
      this.kept.observeRequest(id, message.id, message.method, line, sid)
      return null
    }
    if (message.type === 'control_request') {
      const { request } = message
      if (
        isPlainRecord(request) &&
        request.subtype === 'initialize' &&
        this.initializeKey === null
      ) {
        this.initializeKey = lineGate.controlId(message.request_id)
      }
      return null
    }
    return this.responseKey(message)
  }

  private responseKey(message: JsonObject): string | null {
    if (message.type === 'control_response') {
      const { response } = message
      return isPlainRecord(response) ? lineGate.controlId(response.request_id) : null
    }
    return 'result' in message || 'error' in message ? lineGate.rpcId(message.id) : null
  }
}
