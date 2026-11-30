import type { IncomingHttpHeaders } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { withPrefetchedRolloutReads } from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import {
  AGENT_TOOL_DECISION_HEADER,
  answerAgentToolPluginHooks
} from '../tool-events/agent-tool-plugin-hooks'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import type { IngestBatchItem, IngestHostRpcRequest } from '../host/agent-hook-ingest-host-protocol'
import type { IngestHostRpcReply } from '../host/agent-hook-ingest-host-client'
import type { HostedIngestServerBridge } from './server-hosted-ingest-bridge'
import type { NormalizedLocalHook } from './server-types'

const decisionHeaders = (decisionHeader: string | undefined): IncomingHttpHeaders =>
  decisionHeader ? { [AGENT_TOOL_DECISION_HEADER]: decisionHeader } : {}

function reconstructError(
  item: Extract<IngestBatchItem, { kind: 'transport-interference' }>
): HookRequestTruncatedError {
  return new HookRequestTruncatedError(item.bytesRead, item.contentLength)
}

/**
 * Applies batches and blocking RPCs from the stateless ingest host onto main's single hook-state
 * owner. Uses a zero-promise fast path when items are synchronous, and serializes on a queue
 * whenever an item awaits async ownership, tmux, or Codex rollout prefetch.
 */
export class HostedIngestDispatcher {
  private queue: Promise<void> = Promise.resolve()
  private queuePending = false

  constructor(private readonly bridge: HostedIngestServerBridge) {}

  handleBatch(items: IngestBatchItem[]): void {
    if (this.queuePending) {
      this.enqueueAsync(() => this.processBatchAsync(items, 0))
      return
    }
    for (let index = 0; index < items.length; index += 1) {
      const maybeAsync = this.processItemMaybeSync(items[index]!)
      if (maybeAsync) {
        this.enqueueAsync(async () => {
          await maybeAsync
          await this.processBatchAsync(items, index + 1)
        })
        return
      }
    }
  }

  handleRpc(
    request: IngestHostRpcRequest,
    reply: IngestHostRpcReply,
    registerCancel: (onCancel: () => void) => void
  ): void {
    this.enqueueAsync(() => this.processRpc(request, reply, registerCancel))
  }

  private enqueueAsync(work: () => Promise<void>): void {
    this.queuePending = true
    const next = this.queue
      .then(work)
      .catch((error) => console.error('[agent-hooks] hosted ingest error', error))
      .finally(() => {
        if (this.queue === next) {
          this.queuePending = false
        }
      })
    this.queue = next
  }

  private async processBatchAsync(items: IngestBatchItem[], startIndex: number): Promise<void> {
    for (let index = startIndex; index < items.length; index += 1) {
      const maybeAsync = this.processItemMaybeSync(items[index]!)
      if (maybeAsync) {
        await maybeAsync
      }
    }
  }

  private applyStatusLine(item: Extract<IngestBatchItem, { kind: 'claude-statusline' }>): void {
    if (item.statusLineEvent) {
      this.bridge.onClaudeStatusLine(item.statusLineEvent)
    }
    if (item.modelReport) {
      this.bridge.applyClaudeStatusLineModel(item.modelReport)
    }
  }

  private processItemMaybeSync(item: IngestBatchItem): Promise<void> | undefined {
    if (!this.bridge.isCurrent()) {
      return undefined
    }
    if (item.kind === 'transport-interference') {
      this.bridge.recordTransportInterference(item.source, reconstructError(item))
      return undefined
    }
    if (!this.bridge.isStatusCurrent(item.statusHookGeneration)) {
      return undefined
    }
    if (!this.bridge.isOwnerStateInitialized()) {
      return this.processItemAfterInit(item)
    }
    if (item.kind === 'claude-statusline') {
      this.applyStatusLine(item)
      return undefined
    }
    return this.processHookItemMaybeSync(item)
  }

  private async processItemAfterInit(item: IngestBatchItem): Promise<void> {
    await this.bridge.initializeStatusHookOwner()
    if (!this.bridge.isCurrent()) {
      return
    }
    if (item.kind === 'claude-statusline') {
      if (this.bridge.isStatusCurrent(item.statusHookGeneration)) {
        this.applyStatusLine(item)
      }
      return
    }
    if (item.kind === 'hook' && this.bridge.isStatusCurrent(item.statusHookGeneration)) {
      await this.processHookItemMaybeSync(item)
    }
  }

  private processHookItemMaybeSync(
    item: Extract<IngestBatchItem, { kind: 'hook' }>
  ): Promise<void> | undefined {
    this.bridge.trackEmptyPaneKey(item.hookBody)
    const aliasedBody = this.bridge.normalizePaneKeyAlias(item.hookBody)
    if (this.bridge.hasTmuxHookCandidate(item.source, aliasedBody)) {
      return this.processHookItemAsync(item, aliasedBody, true)
    }
    const ownerCheck = this.bridge.checkHookOwner(item.source, aliasedBody)
    if (ownerCheck || item.source === 'codex') {
      return this.processHookItemAsync(item, aliasedBody, false, ownerCheck)
    }
    const toolCallOwner = this.bridge.ingestLocalHook(item.source, aliasedBody)
    this.notifyAfterNonBlockingHook(item.source, aliasedBody, item.decisionHeader, toolCallOwner)
    return undefined
  }

  private async ingestHookAsync(
    source: AgentHookSource,
    aliasedBody: unknown,
    generation: number,
    checkTmux: boolean,
    ownerCheck?: Promise<unknown>
  ): Promise<{ consumedByTmux: boolean; toolCallOwner: NormalizedLocalHook['event'] }> {
    if (checkTmux && (await this.bridge.ingestTmuxHook(source, aliasedBody))) {
      return { consumedByTmux: true, toolCallOwner: null }
    }
    await (ownerCheck ?? (checkTmux ? this.bridge.checkHookOwner(source, aliasedBody) : undefined))
    const prefetch =
      source === 'codex' ? await this.bridge.prefetchCodexRollout(aliasedBody) : undefined
    try {
      if (!this.bridge.isStatusCurrent(generation)) {
        return { consumedByTmux: false, toolCallOwner: null }
      }
      return {
        consumedByTmux: false,
        toolCallOwner: withPrefetchedRolloutReads(prefetch?.reads, () =>
          this.bridge.ingestLocalHook(source, aliasedBody)
        )
      }
    } finally {
      prefetch?.release()
    }
  }

  private async processHookItemAsync(
    item: Extract<IngestBatchItem, { kind: 'hook' }>,
    aliasedBody: unknown,
    checkTmux: boolean,
    ownerCheck?: Promise<unknown>
  ): Promise<void> {
    const { consumedByTmux, toolCallOwner } = await this.ingestHookAsync(
      item.source,
      aliasedBody,
      item.statusHookGeneration,
      checkTmux,
      ownerCheck
    )
    if (!consumedByTmux) {
      this.notifyAfterNonBlockingHook(item.source, aliasedBody, item.decisionHeader, toolCallOwner)
    }
  }

  private notifyAfterNonBlockingHook(
    source: AgentHookSource,
    aliasedBody: unknown,
    decisionHeader: string | undefined,
    toolCallOwner: NormalizedLocalHook['event']
  ): void {
    if (!toolCallOwner) {
      return
    }
    if (source === 'claude') {
      this.bridge.observeClaudePermission(toolCallOwner)
    }
    if (pluginHookWanted('agent.tool.before') || pluginHookWanted('agent.tool.after')) {
      void answerAgentToolPluginHooks(
        source,
        aliasedBody,
        decisionHeaders(decisionHeader),
        toolCallOwner
      ).catch(() => undefined)
    }
  }

  private async processRpc(
    request: IngestHostRpcRequest,
    reply: IngestHostRpcReply,
    registerCancel: (onCancel: () => void) => void
  ): Promise<void> {
    if (!this.bridge.isCurrent()) {
      reply({ status: 204 })
      return
    }
    if (request.kind === 'startup-prompt-claim') {
      const claim = this.bridge.onStartupPromptClaim(request.body)
      reply({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          allowed: claim === true,
          ...(claim === 'pending' ? { pending: true } : {})
        })
      })
      return
    }
    if (!this.bridge.isStatusCurrent(request.statusHookGeneration)) {
      reply({ status: 404 })
      return
    }
    if (request.kind === 'claude-agent-view') {
      const result = await this.bridge.receiveClaudeAgentView(request.body)
      reply({ status: 200, contentType: 'application/json', body: JSON.stringify(result) })
      return
    }
    await this.bridge.initializeStatusHookOwner()
    if (!this.bridge.isStatusCurrent(request.statusHookGeneration)) {
      reply({ status: 404 })
      return
    }
    this.bridge.trackEmptyPaneKey(request.hookBody)
    const aliasedBody = this.bridge.normalizePaneKeyAlias(request.hookBody)
    const isTmux = this.bridge.hasTmuxHookCandidate(request.source, aliasedBody)
    const { consumedByTmux, toolCallOwner } = await this.ingestHookAsync(
      request.source,
      aliasedBody,
      request.statusHookGeneration,
      isTmux,
      isTmux ? undefined : this.bridge.checkHookOwner(request.source, aliasedBody)
    )
    if (consumedByTmux) {
      reply({ status: 204 })
      return
    }
    if (
      toolCallOwner &&
      request.source === 'claude' &&
      this.bridge.holdHostedClaudePermission(
        request.decisionHeader,
        toolCallOwner,
        (body) => reply({ status: 200, contentType: 'application/json', body }),
        registerCancel
      )
    ) {
      return
    }
    if (
      !toolCallOwner ||
      (!pluginHookWanted('agent.tool.before') && !pluginHookWanted('agent.tool.after'))
    ) {
      reply({ status: 204 })
      return
    }
    const answer = await answerAgentToolPluginHooks(
      request.source,
      aliasedBody,
      decisionHeaders(request.decisionHeader),
      toolCallOwner
    )
    reply(answer ? { status: 200, contentType: 'application/json', body: answer } : { status: 204 })
  }
}
