import { isJiraMobileSetup } from '../../../../src/shared/work-items/jira-mobile-setup'
import { BridgeJiraSetupRefusal, bridgeJiraSetupRefusal } from './bridge-jira-setup-authority'
import { classifyExactGitHubOperation } from '../../../../src/shared/github/work-items/exact-work-item-operation'
import {
  captureGitHubInvocation,
  GITHUB_TARGET_CHECK_TIMED_OUT,
  requireExactGitHubOperations,
  githubOperationResponse
} from '../../source-control/review/github-operations/github-target-invocation'
import { openRpcRequestBudget } from '../../transport/rpc/rpc-request-budget'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { bridgePendingRequestCap } from '../bridge/protocol/bridge-caps'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import { BridgeHostDisposedError } from './bridge-host-errors'
import { isBridgeNativeMethod } from '../bridge/native-capabilities/bridge-native-verbs'
import { substituteBridgePageClientIdentity } from '../bridge/client-state/bridge-page-client-identity'

type RequestMessage = Extract<BridgeClientMessage, { type: 'request' }>

// Suppress cancelled requests’ late replies so an id the page abandoned cannot receive an old answer.
type PendingRequest = { live: boolean; retire?: () => void }

export type BridgeHostRequestDeps = {
  client: RpcClient
  isIdTaken: (id: string) => boolean
  sendReply: (id: string, payload: RpcResponse) => void
  sendError: (id: string, error: unknown) => void
  capExceeded: (message: string) => Error
  serveNative: (id: string, method: string, params: unknown) => Promise<RpcResponse>
  readClientIdentity: () => string | null
  admitsJiraSetup?: (stamp: unknown) => boolean
}

// pending tracks what the page still awaits; inFlight retains uncancellable desktop calls through close/cancel so a replacement document cannot regain their occupied slots.
export class BridgeHostRequests {
  private readonly pending = new Map<string, PendingRequest>()
  private inFlight = 0

  constructor(private readonly deps: BridgeHostRequestDeps) {}

  has(id: string): boolean {
    return this.pending.has(id)
  }

  // sendRequest cannot cancel desktop execution; only suppress its now-unwanted reply.
  cancel(id: string): void {
    const record = this.pending.get(id)
    if (record !== undefined) {
      this.settle(id, record)
    }
  }

  private settle(id: string, record: PendingRequest): boolean {
    if (!record.live) {
      return false
    }
    record.live = false
    record.retire?.()
    this.pending.delete(id)
    return true
  }

  // Replay the exact argument arity for the golden recorder. Fence native requests here; native subscriptions are fenced separately in handleSubscribe.
  private forward(message: RequestMessage, record: PendingRequest): Promise<RpcResponse> {
    const { client } = this.deps
    if (isBridgeNativeMethod(message.method)) {
      return this.deps.serveNative(message.id, message.method, message.params)
    }
    // Replace the page’s identity placeholder on this request path too; failures reach open’s normal refusal catch.
    const params = substituteBridgePageClientIdentity(
      message.params,
      this.deps.readClientIdentity()
    )
    const options =
      message.envelope === undefined
        ? message.options
        : { ...message.options, envelope: message.envelope }
    if (isJiraMobileSetup(message.method)) {
      const { id, method } = message
      const { jiraSetupStamp, ...envelope } = message.envelope ?? {}
      const abort = new AbortController()
      record.retire = () => abort.abort()
      const beforeSend = () => {
        if (
          !record.live ||
          this.pending.get(id) !== record ||
          !this.deps.admitsJiraSetup?.(jiraSetupStamp)
        ) {
          throw new BridgeJiraSetupRefusal()
        }
      }
      beforeSend()
      return client
        .sendRequest(method, params, {
          ...options,
          envelope,
          failWhenDisconnected: true,
          signal: abort.signal,
          beforeSend
        })
        .catch((error: unknown) => {
          if (error instanceof BridgeJiraSetupRefusal) {
            return bridgeJiraSetupRefusal(id)
          }
          throw error
        })
    }
    const bound = classifyExactGitHubOperation(message.method, params, message.envelope)
    if (bound) {
      return this.forwardExact(message, params, record)
    }
    if (options !== undefined) {
      return client.sendRequest(message.method, params, options)
    }
    return 'params' in message
      ? client.sendRequest(message.method, params)
      : client.sendRequest(message.method)
  }

  private async forwardExact(
    message: RequestMessage,
    params: unknown,
    record: PendingRequest
  ): Promise<RpcResponse> {
    const { client } = this.deps
    const invocation = captureGitHubInvocation(
      client,
      () => record.live && this.pending.get(message.id) === record
    )
    record.retire = invocation.retire
    const options = { timeoutMs: 30_000, ...message.options }
    // The check and the action share the page's one deadline, as on native; only the budget spans both legs.
    const budget = openRpcRequestBudget({ ...options, budgetSpansConnect: true })
    const remaining = () => {
      if (budget.deadline === null) {
        return options.timeoutMs
      }
      const ms = budget.deadline - Date.now()
      if (ms <= 0) {
        throw new Error(GITHUB_TARGET_CHECK_TIMED_OUT)
      }
      return ms
    }
    try {
      // This is the native first hop, not the final executionHost named by the operation.
      const status = await invocation.status({ ...options, timeoutMs: remaining() })
      requireExactGitHubOperations(status)
      invocation.assertCurrent()
      return githubOperationResponse(
        await client.sendRequest(message.method, params, {
          ...options,
          timeoutMs: remaining(),
          envelope: message.envelope,
          beforeSend: invocation.assertCurrent
        })
      )
    } finally {
      invocation.retire()
    }
  }

  open(message: RequestMessage): void {
    const { id } = message
    // Refuse a colliding newcomer without settling the existing request under that id.
    if (this.pending.has(id) || this.deps.isIdTaken(id)) {
      this.deps.sendError(id, this.deps.capExceeded('that id is already in flight'))
      return
    }
    const cap = bridgePendingRequestCap(isBridgeNativeMethod(message.method))
    if (this.inFlight >= cap) {
      this.deps.sendError(id, this.deps.capExceeded(`over ${cap} requests`))
      return
    }
    const record: PendingRequest = { live: true }
    this.pending.set(id, record)
    let answer: Promise<RpcResponse>
    try {
      answer = this.forward(message, record)
    } catch (error) {
      this.settle(id, record)
      if (error instanceof BridgeJiraSetupRefusal) {
        this.deps.sendReply(id, bridgeJiraSetupRefusal(id))
      } else {
        this.deps.sendError(id, error)
      }
      return
    }
    this.inFlight += 1
    void answer.then(
      (payload) => {
        this.inFlight -= 1
        if (this.settle(id, record)) {
          this.deps.sendReply(id, payload)
        }
      },
      (error: unknown) => {
        this.inFlight -= 1
        if (this.settle(id, record)) {
          this.deps.sendError(id, error)
        }
      }
    )
  }

  closeAll(notify: boolean): void {
    for (const [id, record] of this.pending) {
      record.live = false
      record.retire?.()
      // Use delivery-unknown because desktop execution may have happened; definite failure would invite unsafe retry.
      if (notify) {
        this.deps.sendError(id, markRpcDeliveryUnknown(new BridgeHostDisposedError()))
      }
    }
    this.pending.clear()
  }
}
