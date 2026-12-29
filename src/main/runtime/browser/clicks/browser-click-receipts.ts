import { createHash } from 'node:crypto'
import {
  describeBrowserClickReceipt,
  receiptPageAddress,
  type BrowserClickOutcome,
  type BrowserClickReceipt,
  type BrowserClickReceiptResult
} from '#shared/browser/automation/browser-click-receipt'
import {
  BROWSER_EXPECTED_URL_MISMATCH_CODE,
  BrowserExpectedUrlMismatch
} from '#shared/browser/client-hosting/browser-expected-url'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { BrowserClickParams } from '#shared/rpc-contract/browser/browser-interaction-params'
import { isPlainRecord } from '#shared/validation/plain-record'
import { BrowserError } from '../../../browser/browser-error'
import { ClickDelivery, runWithClickDelivery } from '../../../browser/click-delivery'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { orchestrationDbClassLoading } from '../../orchestration/db/orchestration-db-class'
import {
  rpcCallerOperationKey,
  type RpcCallerIdentity
} from '../../rpc/callers/rpc-caller-identity'

const METHOD = 'browser.click'

export type BrowserClickCaller = {
  identity: RpcCallerIdentity | undefined
  evidence: OrchestrationCompatibilityEvidence | undefined
}

/** `params` have passed the method's schema. */
export function isReceiptedClick(
  method: string,
  params: unknown
): params is BrowserClickParams & { requestId: string } {
  return method === METHOD && isPlainRecord(params) && typeof params.requestId === 'string'
}

/** Runs a click at most once per caller and request ID, and keeps what became of it. */
export class BrowserClickReceipts {
  private readonly running = new Map<string, Promise<unknown>>()

  constructor(private readonly runtime: OrcaRuntimeService) {}

  async click(
    caller: BrowserClickCaller,
    { requestId: givenId, ...click }: BrowserClickParams & { requestId: string },
    perform: (click: BrowserClickParams) => Promise<unknown>
  ): Promise<unknown> {
    const requestId = givenId.toLowerCase()
    const callerFingerprint = receiptOwner(caller)
    await orchestrationDbClassLoading()
    const { mutationReceipts } = this.runtime.parts.orchestration.getOrchestrationDbForReceipts()
    const identity = { callerFingerprint, requestId, method: METHOD, payloadHash: hash(click) }
    const { disposition, row } = mutationReceipts.beginMutationReceipt(identity)
    const key = `${callerFingerprint}:${requestId}`
    if (disposition !== 'started') {
      const running = this.running.get(key)
      return running
        ? withReplay(await running)
        : replayReceipt(click.element, readReceipt(requestId, row.receipt))
    }
    const record = (receipt: Omit<BrowserClickReceipt, 'requestId' | 'recordedAt'>) => {
      const stored = { requestId, recordedAt: new Date().toISOString(), ...receipt }
      mutationReceipts.completeMutationReceipt({ ...identity, receipt: JSON.stringify(stored) })
      return stored
    }
    // Before the click: a crash from here on leaves a true answer, in a completed row that can expire.
    record({ outcome: 'unknown', urlBefore: null, urlAfter: null, pageChanged: null })
    const active = this.perform(click, perform, record)
    this.running.set(key, active)
    try {
      return await active
    } finally {
      this.running.delete(key)
    }
  }

  async show(caller: BrowserClickCaller, givenId: string): Promise<BrowserClickReceiptResult> {
    const requestId = givenId.toLowerCase()
    const callerFingerprint = receiptOwner(caller)
    await orchestrationDbClassLoading()
    const row = this.runtime.parts.orchestration
      .getExistingOrchestrationDbForReceipts()
      ?.mutationReceipts.getMutationReceipt(callerFingerprint, requestId)
    const recorded = row?.method === METHOD
    const receipt = readReceipt(requestId, recorded ? row.receipt : null)
    const running = this.running.has(`${callerFingerprint}:${requestId}`)
    return {
      ...receipt,
      recorded,
      running,
      interpretation: describeBrowserClickReceipt({ ...receipt, recorded, running })
    }
  }

  private async perform(
    click: BrowserClickParams,
    perform: (click: BrowserClickParams) => Promise<unknown>,
    record: (receipt: Omit<BrowserClickReceipt, 'requestId' | 'recordedAt'>) => BrowserClickReceipt
  ): Promise<unknown> {
    const save = (
      outcome: BrowserClickOutcome,
      effects?: unknown
    ): BrowserClickReceipt | undefined => {
      const urlBefore = receiptPageAddress(delivery.urlBefore)
      const urlAfter = receiptPageAddress(readUrlAfter(delivery, effects))
      try {
        return record({
          outcome,
          urlBefore,
          urlAfter,
          pageChanged: readPageChanged(effects, urlBefore, urlAfter)
        })
      } catch (error) {
        // The stored "unknown" still stands, and a failed write must not turn a click into an error.
        console.warn('[browser] Click receipt could not be saved', error)
        return undefined
      }
    }
    // Sent is still "unknown", but a crash or failure from here on keeps the address.
    const delivery = new ClickDelivery((phase) =>
      save(phase === 'delivered' ? 'delivered' : 'unknown')
    )
    let result: unknown
    try {
      result = await runWithClickDelivery(delivery, () => perform(click))
    } catch (error) {
      if (!delivery.delivered && (delivery.withdraw() || provesNothingSent(error))) {
        save('not_delivered')
      }
      throw error
    }
    const receipt = save('delivered', isPlainRecord(result) ? result.effects : undefined)
    return isPlainRecord(result) && receipt
      ? { ...result, receipt: { ...receipt, replayed: false } }
      : result
  }
}

const receiptsByRuntime = new WeakMap<OrcaRuntimeService, BrowserClickReceipts>()

export function getBrowserClickReceipts(runtime: OrcaRuntimeService): BrowserClickReceipts {
  const existing = receiptsByRuntime.get(runtime)
  if (existing) {
    return existing
  }
  const receipts = new BrowserClickReceipts(runtime)
  receiptsByRuntime.set(runtime, receipts)
  return receipts
}

/** The transport's caller plus the chat or terminal its CLI names, so agents sharing one CLI stay apart. */
function receiptOwner({ identity, evidence }: BrowserClickCaller): string {
  if (!identity) {
    throw new BrowserError(
      'invalid_argument',
      'Orca cannot tell which caller this is, so it keeps no click receipt for it. Nothing was clicked.'
    )
  }
  const agent = evidence?.agentSessionId
    ? ['session', evidence.agentSessionId]
    : evidence?.terminalHandle
      ? ['terminal', evidence.terminalHandle]
      : []
  return hash([METHOD, rpcCallerOperationKey(identity), ...agent])
}

function hash(value: unknown): string {
  const ordered = isPlainRecord(value)
    ? Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
    : value
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex')
}

function provesNothingSent(error: unknown): boolean {
  if (!(error instanceof BrowserError)) {
    return false
  }
  if (error.code === BROWSER_EXPECTED_URL_MISMATCH_CODE) {
    const mismatch = BrowserExpectedUrlMismatch.safeParse(error.data)
    return mismatch.success && !mismatch.data.mayHaveStarted
  }
  // The helper reports this while finding the element, before any input.
  return error.code === 'browser_stale_ref'
}

function readUrlAfter(delivery: ClickDelivery, effects: unknown): string | null | undefined {
  if (delivery.urlAfter !== undefined || !isPlainRecord(effects)) {
    return delivery.urlAfter
  }
  // Effects name the URL only when the click changed it.
  return typeof effects.url === 'string' ? effects.url : delivery.urlBefore
}

function readPageChanged(
  effects: unknown,
  urlBefore: string | null,
  urlAfter: string | null
): boolean | null {
  if (urlBefore !== null && urlAfter !== null && urlBefore !== urlAfter) {
    return true
  }
  if (!isPlainRecord(effects)) {
    return null
  }
  if (
    effects.url !== undefined ||
    effects.title !== undefined ||
    effects.loading === true ||
    isPlainRecord(effects.page)
  ) {
    return true
  }
  return effects.page === 'unchanged' ? false : null
}

function readReceipt(
  requestId: string,
  stored: string | null
): Omit<BrowserClickReceipt, 'recordedAt'> & { recordedAt: string | null } {
  const unknown = {
    requestId,
    outcome: 'unknown' as const,
    recordedAt: null,
    urlBefore: null,
    urlAfter: null,
    pageChanged: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `record` above writes this method's receipts.
  return stored ? { ...unknown, ...(JSON.parse(stored) as BrowserClickReceipt) } : unknown
}

function withReplay(result: unknown): unknown {
  return isPlainRecord(result) && isPlainRecord(result.receipt)
    ? { ...result, receipt: { ...result.receipt, replayed: true } }
    : result
}

function replayReceipt(element: string, receipt: ReturnType<typeof readReceipt>): unknown {
  const replayed = { ...receipt, replayed: true }
  if (receipt.outcome === 'delivered') {
    return { clicked: element, receipt: replayed }
  }
  throw new BrowserError(
    receipt.outcome === 'not_delivered'
      ? 'browser_click_not_delivered'
      : 'browser_click_outcome_unknown',
    `Request ${receipt.requestId} was already used, so it did not click again. ${describeBrowserClickReceipt({ outcome: receipt.outcome, recorded: true, running: false })}`,
    { receipt: replayed }
  )
}
