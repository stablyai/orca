import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeAgentViewBridge } from '../../claude/agent-view/agent-view-bridge'
import type { ClaudePermissionHookHolds } from './claude-permission-hook-hold'
import type { NormalizedLocalHook } from './server-types'
import {
  AGENT_TOOL_DECISION_HEADER,
  answerAgentToolPluginHooks
} from '../tool-events/agent-tool-plugin-hooks'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import type { AgentHookIngestHostClient } from '../ingest-host/agent-hook-ingest-host-client'
import type { IngestHostRpcRequest } from '../ingest-host/agent-hook-ingest-protocol'

export class HostedRpcAbortRegistry {
  private readonly listenersById = new Map<number, Set<() => void>>()

  register(id: number, listener: () => void): () => void {
    let listeners = this.listenersById.get(id)
    if (!listeners) {
      listeners = new Set()
      this.listenersById.set(id, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = this.listenersById.get(id)
      current?.delete(listener)
      if (current && current.size === 0) {
        this.listenersById.delete(id)
      }
    }
  }

  fire(id: number): void {
    const listeners = this.listenersById.get(id)
    if (!listeners) {
      return
    }
    this.listenersById.delete(id)
    for (const listener of listeners) {
      listener()
    }
  }

  abortAll(): void {
    const entries = [...this.listenersById.values()]
    this.listenersById.clear()
    for (const listeners of entries) {
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

export type HostedRpcContext = {
  client: AgentHookIngestHostClient
  isCurrentHost: () => boolean
  isStatusCurrent: () => boolean
  onStartupPromptClaim: ((body: unknown) => boolean | 'pending') | null
  claudeAgentViews: ClaudeAgentViewBridge
  claudeViewMayGoQuiet: (body: unknown) => boolean
  claudePermissionHooks: ClaudePermissionHookHolds
  ensureOwnerInitialized: () => Promise<void>
  ingestHookBody: (
    source: AgentHookSource,
    hookBody: unknown,
    isStatusCurrent: () => boolean
  ) => Promise<{ aliasedBody: unknown; toolCallOwner: NormalizedLocalHook['event'] }>
  enqueueHookWork: (work: () => Promise<void>) => void
  aborts: HostedRpcAbortRegistry
}

export function dispatchHostedRpcRequest(
  context: HostedRpcContext,
  request: IngestHostRpcRequest
): void {
  const { client } = context
  if (request.kind === 'startup-prompt-claim') {
    try {
      const claim = context.onStartupPromptClaim?.(request.body)
      client.sendReply(
        request.id,
        200,
        'application/json',
        JSON.stringify({
          allowed: claim === true,
          ...(claim === 'pending' ? { pending: true } : {})
        })
      )
    } catch {
      client.sendReply(request.id, 200, 'application/json', '{"allowed":false}')
    }
    return
  }

  if (request.kind === 'claude-agent-view') {
    if (!context.isStatusCurrent()) {
      client.sendReply(request.id, 404)
      return
    }
    void (async () => {
      try {
        const { durable, observed, ...reply } = context.claudeAgentViews.receive(request.body, {
          sameMachine: context.claudeViewMayGoQuiet(request.body)
        })
        const saved = (durable || observed) && (await context.claudeAgentViews.saved())
        client.sendReply(
          request.id,
          200,
          'application/json',
          JSON.stringify(saved ? { ...reply, durable, observed } : reply)
        )
      } catch {
        client.sendReply(request.id, 204)
      }
    })()
    return
  }

  // hook-decision: serialize after any prior batched hooks so pane state order matches arrival.
  context.enqueueHookWork(async () => {
    try {
      if (!context.isStatusCurrent()) {
        client.sendReply(request.id, 404)
        return
      }
      await context.ensureOwnerInitialized()
      if (!context.isStatusCurrent()) {
        client.sendReply(request.id, 404)
        return
      }
      const { aliasedBody, toolCallOwner } = await context.ingestHookBody(
        request.source,
        request.body,
        context.isStatusCurrent
      )
      if (!toolCallOwner) {
        client.sendReply(request.id, 204)
        return
      }
      if (
        request.source === 'claude' &&
        context.claudePermissionHooks.holdHosted(
          request.decisionHeader,
          {
            reply: (body) => {
              if (!context.isCurrentHost()) {
                return false
              }
              client.sendReply(request.id, 200, 'application/json', body)
              return true
            },
            onAbort: (listener) => context.aborts.register(request.id, listener)
          },
          toolCallOwner
        )
      ) {
        return
      }
      if (pluginHookWanted('agent.tool.before') || pluginHookWanted('agent.tool.after')) {
        const headers = request.decisionHeader
          ? { [AGENT_TOOL_DECISION_HEADER]: request.decisionHeader }
          : {}
        const answer = await answerAgentToolPluginHooks(
          request.source,
          aliasedBody,
          headers,
          toolCallOwner
        )
        if (answer) {
          client.sendReply(request.id, 200, 'application/json', answer)
          return
        }
      }
      client.sendReply(request.id, 204)
    } catch {
      client.sendReply(request.id, 204)
    }
  })
}
