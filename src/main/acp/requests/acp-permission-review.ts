import { createHash } from 'node:crypto'
import { wasRepairedForPresentation } from '../protocol/acp-permission-requests'
import type { RequestPermissionRequest, SessionUpdate } from '../generated/acp-protocol.generated'

type Delivery = Readonly<{
  sessionId: string
  providerSessionId: string
  turnId: string
  toolCallId: string
  inputHash: string
}>

// Only a host that independently constrains this exact sandboxed write can attest it.
// inputHash is SHA-256 of UTF-8 JSON.stringify([file_path, content]).
export type DshDeliveryReviewer = (delivery: Delivery) =>
  | {
      valid: () => boolean
      decide: (signal: AbortSignal) => Promise<'allow-once' | 'reject-once' | 'ask'>
    }
  | undefined

function exactKeys(input: object, keys: string[]): boolean {
  return Object.keys(input).length === keys.length && keys.every((key) => Object.hasOwn(input, key))
}

function deliveryHash(update: SessionUpdate): string | undefined {
  if (
    update.sessionUpdate !== 'tool_call' ||
    update.title !== 'write' ||
    update.status !== 'in_progress' ||
    update.kind !== 'other' ||
    !exactKeys(update, ['sessionUpdate', 'toolCallId', 'title', 'kind', 'status', 'rawInput'])
  ) {
    return
  }
  const raw = update.rawInput
  if (
    !raw ||
    typeof raw !== 'object' ||
    !exactKeys(raw, ['file_path', 'content']) ||
    !('file_path' in raw) ||
    typeof raw.file_path !== 'string' ||
    !/^[a-z0-9-]{1,64}\.(json|txt)$/.test(raw.file_path) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\./.test(raw.file_path) ||
    !('content' in raw) ||
    typeof raw.content !== 'string' ||
    raw.content.length > 65536
  ) {
    return
  }
  return createHash('sha256')
    .update(JSON.stringify([raw.file_path, raw.content]))
    .digest('hex')
}

function singleUsePair(request: RequestPermissionRequest): boolean {
  return (
    !wasRepairedForPresentation(request) &&
    exactKeys(request, ['toolCall', 'sessionId', 'options']) &&
    exactKeys(request.toolCall, ['toolCallId']) &&
    request.options.length === 2 &&
    request.options.every((o) => exactKeys(o, ['name', 'kind', 'optionId'])) &&
    request.options.some((o) => o.kind === 'allow_once' && o.optionId === 'allow-once') &&
    request.options.some((o) => o.kind === 'reject_once' && o.optionId === 'reject-once')
  )
}

type Decision = 'allow-once' | 'reject-once' | undefined

/** One acquisition. A duplicate call or partial update invalidates even a pending decision. */
export class AcpPermissionReview {
  private readonly calls = new Map<string, string | symbol | undefined>()
  private turn: string | undefined
  private overflow = false

  constructor(
    private readonly sessionId: string,
    private readonly attest: DshDeliveryReviewer
  ) {}

  observe(turn: string | null, update: SessionUpdate): void {
    if (
      !turn ||
      (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
    ) {
      return
    }
    if (turn !== this.turn) {
      this.calls.clear()
      this.turn = turn
      this.overflow = false
    }
    if (this.calls.size >= 256) {
      this.overflow = true
      this.calls.clear()
    }
    const id = update.toolCallId
    if (!this.overflow && id && id.length <= 256) {
      this.calls.set(id, this.calls.has(id) ? undefined : deliveryHash(update))
    }
  }

  async evaluate(
    request: RequestPermissionRequest,
    turn: string,
    signal: AbortSignal
  ): Promise<(() => Decision) | undefined> {
    const id = request.toolCall.toolCallId
    const inputHash = this.calls.get(id)
    if (turn === this.turn && typeof inputHash === 'symbol') {
      this.calls.set(id, undefined)
    }
    if (turn !== this.turn || typeof inputHash !== 'string') {
      return
    }
    // Claim once, before any asynchronous work. A second request voids the claim.
    const claim = Symbol()
    this.calls.set(id, claim)
    if (signal.aborted || !singleUsePair(request)) {
      return
    }
    const providerSessionId = request.sessionId
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    const deadline = performance.now() + 5000
    const timer = setTimeout(abort, 5000)
    signal.addEventListener('abort', abort, { once: true })
    try {
      const proof = this.attest(
        Object.freeze({
          sessionId: this.sessionId,
          providerSessionId,
          turnId: turn,
          toolCallId: id,
          inputHash
        })
      )
      if (proof?.valid() !== true || signal.aborted) {
        return
      }
      const cancelled = new Promise<undefined>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
      })
      const decision = await Promise.race([cancelled, proof.decide(controller.signal)])
      if (controller.signal.aborted || (decision !== 'allow-once' && decision !== 'reject-once')) {
        return
      }
      return () => {
        if (
          signal.aborted ||
          performance.now() >= deadline ||
          this.turn !== turn ||
          this.calls.get(id) !== claim ||
          request.sessionId !== providerSessionId ||
          request.toolCall.toolCallId !== id ||
          !singleUsePair(request)
        ) {
          return
        }
        this.calls.set(id, undefined)
        try {
          return proof.valid() === true ? decision : undefined
        } catch {
          return undefined
        }
      }
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
}
