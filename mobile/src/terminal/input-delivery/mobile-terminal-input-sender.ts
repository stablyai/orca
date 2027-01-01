import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import { readTerminalSendAcknowledgment } from '#shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import {
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_MAX_WAITERS,
  TERMINAL_ORDERED_INPUT_WINDOW,
  terminalOrderedInputControls,
  terminalOrderedInputByteLength
} from '#shared/terminal/input/terminal-ordered-input'
import { canAnswerTerminalQuestion } from '#shared/terminal/input/terminal-question'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  terminalInputSend,
  terminalInputSessionOpen
} from '../host-operations/mobile-terminal-operations'
import { terminalGestureInputKind } from '../pointer-input/terminal-gesture-input'
import { terminalAsks, terminalQuestionSeen } from './terminal-question'
import {
  acquireTerminalInputOwner,
  canMergeTerminalInputBatch,
  dropStaleQueuedTerminalScroll,
  isScrollInput,
  refused,
  isTerminalInputBatchCurrent,
  isTerminalInputOwnerConnected,
  isTerminalInputOwnerCurrent,
  type TerminalInputEnqueueOptions,
  type Params,
  type Caller,
  type Batch,
  type Owner
} from './mobile-terminal-input-owner'
import {
  canDispatchScroll,
  clearScrollTimer,
  recordTerminalInputLatency
} from './terminal-scroll-pacing'

const INPUT_PREPARE_TIMEOUT_MS = 2_000

export class MobileTerminalInputSender {
  private readonly owners = new Map<string, Owner>()
  private client: RpcClient | null = null
  private bytes = 0
  private waiters = 0
  private active = 0
  private activeScroll = 0

  private acquireOwner(
    client: RpcClient,
    params: Pick<Params, 'terminal' | 'client'>,
    capable: boolean
  ): Owner | null {
    if (this.client !== client) {
      for (const owner of this.owners.values()) {
        this.fail(owner)
      }
      this.owners.clear()
      this.client = client
    }
    const owner = acquireTerminalInputOwner(
      this.owners,
      client,
      params.terminal,
      capable,
      (owner) => this.fail(owner)
    )
    if (owner?.strict) {
      const identity = params.client
      if (
        identity?.type !== 'mobile' ||
        !identity.id ||
        (owner.clientId !== undefined && identity.id !== owner.clientId)
      ) {
        return null
      }
      owner.clientId = identity.id
    }
    return owner
  }

  prepare(client: RpcClient, terminal: string, clientId: string): void {
    if (client.getState() !== 'connected' || !clientId) {
      return
    }
    const owner = this.acquireOwner(
      client,
      { terminal, client: { id: clientId, type: 'mobile' } },
      true
    )
    // A second open replaces the host's token, even when the first session is idle.
    if (owner?.strict && !owner.token && !owner.opening && !owner.pending.length) {
      void this.open(owner, true)
    }
  }

  request(
    client: RpcClient,
    params: Params,
    options: SendRequestOptions | undefined,
    capable: boolean,
    enqueue: TerminalInputEnqueueOptions = {}
  ): Promise<RpcResponse> {
    // A paste that has begun has to end, or the program takes all that follows for a part of it.
    const seen =
      params.text === BRACKETED_PASTE_END
        ? {}
        : terminalQuestionSeen(params.terminal, {
            pressedAt: enqueue.pressedAt,
            scrolls: enqueue.gestureDeadline !== undefined
          })
    if (
      !seen ||
      client.getState() !== 'connected' ||
      enqueue.signal?.aborted ||
      options?.signal?.aborted
    ) {
      return this.refuse(params.terminal, enqueue)
    }
    params = { ...params, ...seen }
    const target = this.acquireOwner(client, params, capable)
    if (!target) {
      return this.refuse(params.terminal, enqueue)
    }
    if (target.strict) {
      params = { ...params, ...terminalOrderedInputControls(params) }
    }
    // A key that can answer goes alone: joined with the next, it answers the next question too.
    const answers = terminalAsks(params.terminal) && canAnswerTerminalQuestion(params.text ?? '')
    const kind =
      enqueue.control || params.enter || params.interrupt || answers
        ? 'control'
        : enqueue.gestureDeadline !== undefined
          ? terminalGestureInputKind(params.text ?? '')
          : 'text'
    const bytes = terminalOrderedInputByteLength(params)
    if (isScrollInput(kind)) {
      this.discardScroll(target, kind)
      // A prolonged stall must not let a swipe retire queued keystrokes or take their last slots.
      if (
        this.waiters >= TERMINAL_ORDERED_INPUT_MAX_WAITERS - TERMINAL_ORDERED_INPUT_WINDOW ||
        this.bytes + bytes > TERMINAL_ORDERED_INPUT_MAX_BYTES
      ) {
        return this.refuse(params.terminal, enqueue)
      }
    } else if (
      this.waiters >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
      this.bytes + bytes > TERMINAL_ORDERED_INPUT_MAX_BYTES
    ) {
      this.fail(target)
      return this.refuse(params.terminal, enqueue)
    }
    let resolve!: (reply: RpcResponse) => void
    const delivery = new Promise<RpcResponse>((done) => {
      resolve = done
    })
    const abort = () => this.fail(target)
    const signal = enqueue.signal ?? options?.signal
    signal?.addEventListener('abort', abort, { once: true })
    const caller: Caller = {
      resolve,
      bytes,
      waiters: 1,
      options: { ...enqueue, signal },
      cleanup: () => signal?.removeEventListener('abort', abort),
      text: params.text
    }
    this.bytes += bytes
    this.waiters += 1
    const tail = target.pending.at(-1)
    if (canMergeTerminalInputBatch(tail, params, options, kind, bytes)) {
      tail.params = { ...tail.params, text: (tail.params.text ?? '') + (params.text ?? '') }
      tail.callers.push(caller)
      tail.deadline = enqueue.gestureDeadline
      this.finish(dropStaleQueuedTerminalScroll(tail, Date.now()), refused(params.terminal))
    } else {
      target.pending.push({
        params,
        options,
        kind,
        deadline: enqueue.gestureDeadline,
        callers: [caller]
      })
    }
    try {
      enqueue.onAdmission?.(true)
    } catch {
      this.fail(target)
    }
    this.pump()
    return delivery
  }

  /** Enqueues a multi-chunk paste atomically as 1 waiter with no tail merging so frames stay within cap and cannot interleave. */
  requestSequence(
    client: RpcClient,
    chunks: readonly Params[],
    options: SendRequestOptions | undefined,
    capable: boolean
  ): Promise<RpcResponse[]> {
    if (chunks.length === 0) {
      return Promise.resolve([])
    }
    const terminal = chunks[0].terminal
    const refuseAll = () => Promise.resolve(chunks.map(() => refused(terminal)))
    const seen = terminalQuestionSeen(terminal)
    if (!seen || client.getState() !== 'connected' || options?.signal?.aborted) {
      return refuseAll()
    }
    const target = this.acquireOwner(client, chunks[0], capable)
    if (
      !target ||
      (target.strict &&
        chunks.some(
          (chunk) =>
            chunk.terminal !== terminal ||
            chunk.client?.type !== 'mobile' ||
            chunk.client.id !== target.clientId
        ))
    ) {
      return refuseAll()
    }
    const framed = chunks[0].text?.startsWith(BRACKETED_PASTE_START)
    const normalized = chunks.map((chunk, index) => ({
      ...chunk,
      // The rest of a framed paste answers nothing, and has to follow its start.
      ...(framed && index > 0 ? {} : seen),
      ...(target.strict ? terminalOrderedInputControls(chunk) : {})
    }))
    const chunkBytes = normalized.map((chunk) => terminalOrderedInputByteLength(chunk))
    const totalBytes = chunkBytes.reduce((sum, size) => sum + size, 0)
    if (
      this.waiters >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
      this.bytes + totalBytes > TERMINAL_ORDERED_INPUT_MAX_BYTES
    ) {
      return refuseAll()
    }
    this.bytes += totalBytes
    this.waiters += 1
    const deliveries = normalized.map((params, index) => {
      let resolve!: (reply: RpcResponse) => void
      const delivery = new Promise<RpcResponse>((done) => {
        resolve = done
      })
      const caller: Caller = {
        resolve,
        bytes: chunkBytes[index],
        waiters: index === normalized.length - 1 ? 1 : 0,
        resolveOnFinish: true,
        options: {},
        cleanup: () => {}
      }
      target.pending.push({ params, options, kind: 'paste', callers: [caller] })
      return delivery
    })
    this.pump()
    return Promise.all(deliveries)
  }

  private refuse(handle: string, enqueue: TerminalInputEnqueueOptions): Promise<RpcResponse> {
    enqueue.onAdmission?.(false)
    return Promise.resolve(refused(handle))
  }

  cancelAll(): void {
    for (const owner of this.owners.values()) {
      this.fail(owner)
    }
  }

  cancelPendingScroll(handle: string): void {
    const owner = this.owners.get(handle)
    if (owner) {
      this.discardScroll(owner)
      this.pump()
    }
  }

  private discardScroll(owner: Owner, keep?: Batch['kind']): void {
    // Only pending work can be withdrawn without leaving a hole in the host sequence.
    for (let i = owner.pending.length - 1; i >= 0; i--) {
      const batch = owner.pending[i]
      if (isScrollInput(batch.kind) && batch.kind !== keep) {
        owner.pending.splice(i, 1)
        this.finish(batch, refused(owner.handle))
        clearScrollTimer(owner)
      }
    }
  }

  private finish(batch: Pick<Batch, 'callers'>, reply: RpcResponse): void {
    for (const caller of batch.callers) {
      caller.cleanup()
      this.bytes -= caller.bytes
      this.waiters -= caller.waiters
      caller.resolve(reply)
    }
    batch.callers = []
  }

  private fail(owner: Owner, cancelIssued = true): void {
    clearScrollTimer(owner)
    owner.failed = true
    if (owner.preparation) {
      owner.preparation.abort()
      owner.opening = false
    }
    if (cancelIssued) {
      owner.canceled = true
    }
    for (const batch of owner.pending.splice(0)) {
      this.finish(batch, refused(owner.handle))
    }
    this.closeBracketedPaste(owner)
    if (!cancelIssued) {
      return
    }
    // Issued work retains its budget until the actual request settles, even after a field cancels.
    for (const batch of owner.active) {
      for (const caller of batch.callers) {
        if (!caller.resolveOnFinish) {
          caller.resolve(refused(owner.handle))
        }
      }
    }
  }

  private pump(): void {
    for (const owner of this.owners.values()) {
      if (!isTerminalInputOwnerCurrent(owner)) {
        if (!isTerminalInputOwnerConnected(owner)) {
          this.fail(owner)
        }
        continue
      }
      if (owner.strict && !owner.token && owner.pending.length && !owner.opening) {
        void this.open(owner)
      }
      while (
        isTerminalInputOwnerCurrent(owner) &&
        owner.pending.length &&
        (owner.strict ? owner.token : !owner.active.size)
      ) {
        const batch = owner.pending[0]
        const now = Date.now()
        this.finish(dropStaleQueuedTerminalScroll(batch, now), refused(owner.handle))
        if (!batch.callers.length || (batch.deadline ?? Infinity) < now) {
          owner.pending.shift()
          this.finish(batch, refused(owner.handle))
          continue
        }
        if (!isTerminalInputBatchCurrent(batch)) {
          if (isScrollInput(batch.kind)) {
            owner.pending.shift()
            this.finish(batch, refused(owner.handle))
            continue
          }
          this.fail(owner)
          break
        }
        if (owner.strict && isScrollInput(batch.kind)) {
          if (!canDispatchScroll(owner, this.activeScroll, now, () => this.pump())) {
            break
          }
          this.activeScroll += 1
        } else {
          if (this.active >= TERMINAL_ORDERED_INPUT_WINDOW) {
            break
          }
          this.active += 1
        }
        owner.pending.shift()
        owner.active.add(batch)
        void this.deliver(owner, batch)
      }
    }
  }

  private async open(owner: Owner, preparing = false): Promise<void> {
    owner.opening = true
    owner.preparation = preparing ? new AbortController() : undefined
    try {
      if (!owner.clientId) {
        throw new Error('terminal_input_missing_identity')
      }
      const started = Date.now()
      const reply = await terminalInputSessionOpen.request(
        owner.client,
        { terminal: owner.handle, client: { id: owner.clientId, type: 'mobile' } },
        {
          failWhenDisconnected: true,
          signal: owner.preparation?.signal,
          timeoutMs: preparing ? INPUT_PREPARE_TIMEOUT_MS : undefined,
          beforeSend: () => {
            if (!isTerminalInputOwnerCurrent(owner)) {
              throw new Error('terminal_input_retired')
            }
          }
        }
      )
      const token = terminalInputSessionOpen.interpret(reply)
      if (isTerminalInputOwnerCurrent(owner) && token) {
        owner.token = token
        recordTerminalInputLatency(owner, Date.now() - started)
      }
    } catch {
      // A speculative failure still allows queued input its ordinary open below.
    } finally {
      owner.preparation = undefined
      owner.opening = false
      if (!owner.token && !preparing) {
        this.fail(owner)
      }
      this.pump()
    }
  }

  private closeBracketedPaste(owner: Owner): void {
    if (!owner.bracketedPasteOpen) {
      return
    }
    owner.bracketedPasteOpen = false
    if (!isTerminalInputOwnerConnected(owner)) {
      return
    }
    const params: Params = {
      terminal: owner.handle,
      text: BRACKETED_PASTE_END,
      enter: false,
      ...(owner.clientId ? { client: { id: owner.clientId, type: 'mobile' as const } } : {}),
      ...(owner.strict && owner.token
        ? { inputSequence: { sessionId: owner.token, seq: ++owner.seq } }
        : {})
    }
    void terminalInputSend
      .request(owner.client, params, { failWhenDisconnected: true })
      .catch(() => {})
  }

  private async deliver(owner: Owner, batch: Batch): Promise<void> {
    let reply = refused(owner.handle)
    const start = Date.now()
    const text = batch.params.text ?? ''
    const opensPaste = text.includes(BRACKETED_PASTE_START) && !text.includes(BRACKETED_PASTE_END)
    const closesPaste = text.includes(BRACKETED_PASTE_END)
    try {
      const params = owner.strict
        ? { ...batch.params, inputSequence: { sessionId: owner.token!, seq: ++owner.seq } }
        : batch.params
      reply = await terminalInputSend.request(owner.client, params, {
        ...batch.options,
        signal: undefined,
        failWhenDisconnected: true,
        beforeSend: () => {
          if (!isTerminalInputOwnerCurrent(owner) || !isTerminalInputBatchCurrent(batch)) {
            throw new Error('terminal_input_retired')
          }
          batch.options?.beforeSend?.()
          if (opensPaste) {
            owner.bracketedPasteOpen = true
          }
        }
      })
      const canceled = owner.canceled === true || !isTerminalInputOwnerConnected(owner)
      const explicitlyRefused =
        reply.ok && readTerminalSendAcknowledgment(reply.result) === 'refused'
      if (opensPaste && explicitlyRefused) {
        // Host confirmed it never wrote the opening frame, so do not emit an unmatched close.
        owner.bracketedPasteOpen = false
      }
      if (canceled || terminalInputSend.interpret(reply) !== true) {
        this.fail(owner, canceled)
        // Its word that it typed nothing, which a lost reply is not.
        if (explicitlyRefused) {
          batch.callers.forEach(({ options }) => options.onAdmission?.(false))
        }
      } else {
        if (closesPaste) {
          owner.bracketedPasteOpen = false
        }
        if (owner.strict) {
          recordTerminalInputLatency(owner, Date.now() - start)
        }
      }
    } catch {
      this.fail(
        owner,
        owner.canceled === true ||
          !isTerminalInputOwnerConnected(owner) ||
          !isTerminalInputBatchCurrent(batch)
      )
    } finally {
      owner.active.delete(batch)
      if (owner.strict && isScrollInput(batch.kind)) {
        this.activeScroll -= 1
      } else {
        this.active -= 1
      }
      this.finish(batch, owner.canceled ? refused(owner.handle) : reply)
      this.pump()
    }
  }
}
