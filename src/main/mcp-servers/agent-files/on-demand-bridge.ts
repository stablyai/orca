import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  InitializeRequestSchema,
  ResultSchema,
  type Notification,
  type Request,
  type Result
} from '@modelcontextprotocol/sdk/types.js'
import { McpPeer } from '../shared-process/shared-mcp-peer'
import { handleOnDemandTool, onDemandTools } from './on-demand-tools'

// Each hop has its own request ids. Route cancellation and progress back to the original call.
function forward(
  peer: McpPeer,
  { method, params }: Request,
  extra: RequestHandlerExtra<Request, Notification>
): Promise<Result> {
  const token = params?._meta?.progressToken
  return peer.request({ method, params }, ResultSchema, {
    signal: extra.signal,
    timeout: 30 * 60_000,
    resetTimeoutOnProgress: true,
    ...(token === undefined
      ? {}
      : {
          onprogress: (progress) =>
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: { ...progress, progressToken: token }
              })
              .catch(() => {})
        })
  })
}

/** One agent and one upstream per bridge. Tool names never address a different server. */
export async function serveOnDemand(
  downstream: Transport,
  upstream: Transport,
  server: string,
  mayUse: () => Promise<boolean>,
  ended: Promise<void>,
  acpApproval = false
): Promise<void> {
  const agent = new McpPeer()
  const target = new McpPeer()
  const closed = Promise.withResolvers<void>()
  agent.onclose = target.onclose = () => closed.resolve()
  let approval: 'form' | 'acp' | 'unsupported' = 'unsupported'
  let initialized = false
  let hasTools = false
  let catalogVersion = 0
  agent.setRequestHandler(InitializeRequestSchema, async (request, extra) => {
    const result = await forward(target, request, extra)
    const elicitation = request.params.capabilities.elicitation
    const forms = !!elicitation && ('form' in elicitation || Object.keys(elicitation).length === 0)
    approval = acpApproval ? 'acp' : forms ? 'form' : 'unsupported'
    const capabilities = result.capabilities
    hasTools = !!capabilities && typeof capabilities === 'object' && 'tools' in capabilities
    initialized = true
    return result
  })
  agent.fallbackRequestHandler = (request, extra) => {
    if (request.method === 'tools/list') {
      return Promise.resolve({ tools: hasTools ? onDemandTools : [] })
    }
    if (request.method === 'tools/call') {
      if (!initialized || !hasTools) {
        throw new Error('No tools are available on this server.')
      }
      return handleOnDemandTool(request.params, extra, {
        upstream: target,
        server,
        mayUse,
        approval,
        catalogVersion: () => catalogVersion,
        dispatch: (call) => forward(target, call, extra)
      })
    }
    return forward(target, request, extra)
  }
  target.fallbackRequestHandler = (request, extra) => forward(agent, request, extra)
  agent.fallbackNotificationHandler = async (notification) => {
    if (notification.method.startsWith('notifications/')) {
      await target.notification(notification)
    }
  }
  target.fallbackNotificationHandler = async (notification) => {
    if (notification.method === 'notifications/tools/list_changed') {
      catalogVersion++
    }
    await agent.notification(notification)
  }
  try {
    await target.connect(upstream)
    await agent.connect(downstream)
    await Promise.race([ended, closed.promise])
  } finally {
    await Promise.allSettled([agent.close(), target.close()])
  }
}
