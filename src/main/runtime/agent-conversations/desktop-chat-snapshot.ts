import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import {
  AGENT_READ_DEFAULT_LIMIT,
  AGENT_CONVERSATION_REFUSAL_CODES as CODES
} from '#shared/agent-conversations/agent-conversation-contracts'
import type {
  DesktopChatReply,
  DesktopChatRequest,
  DesktopChatSnapshot
} from '#shared/agent-conversations/desktop-chat-snapshot'
import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import type { RpcContext } from '../rpc/core'
import { AgentConversationRefusal } from './agent-conversation-refusal'

async function pairedHost(selector: string) {
  const environments = await listEnvironments(getAppEnvironment().getPath('userData'))
  const matches = environments.filter((host) => host.id === selector || host.name === selector)
  if (matches.length !== 1) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      'Specify one saved pairing by ID from orca environment list.'
    )
  }
  const host = matches[0]
  return { environmentId: host.id, pairingRevision: host.pairingRevision ?? host.createdAt }
}

export async function readDesktopChatSnapshot(
  { runtime, caller, pairedDeviceId }: RpcContext,
  params: { environment: string; id?: string; limit?: number }
): Promise<DesktopChatSnapshot> {
  if (caller?.kind !== 'local-cli' || pairedDeviceId !== undefined) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      'Desktop chat snapshots require the local CLI.'
    )
  }
  const id = params.id?.trim()
  const sessionId = id && isOrcaSessionId(id) ? id : parseOrcaSessionAddress(id)
  if (params.id !== undefined && !sessionId) {
    throw new AgentConversationRefusal(CODES.invalidId, 'Expected an Orca session ID.')
  }
  const host = await pairedHost(params.environment)
  const payload: DesktopChatRequest = {
    ...host,
    ...(sessionId ? { sessionId } : {}),
    limit: params.limit ?? AGENT_READ_DEFAULT_LIMIT
  }
  const desktop = getRuntimeDesktopSurface()
  await runtime.windowOwnership.ready
  const windows = runtime.windowOwnership.listWindows().windows
  const ids = new Set<number>()
  for (const window of windows) {
    const windowId = desktop.windowIdOfKey?.(window.windowKey)
    if (windowId != null && desktop.hasLiveRenderer(windowId)) {
      ids.add(windowId)
    }
  }
  if (!ids.size) {
    throw new AgentConversationRefusal(CODES.unavailable, 'No Orca desktop window is available.')
  }
  const replies = await Promise.all(
    Array.from(ids, (windowId) =>
      desktop.requestRenderer<DesktopChatReply>(windowId, {
        channel: 'nativeChat:requestSnapshot',
        replyChannel: 'nativeChat:snapshotReply',
        payload,
        timeoutMs: 5000,
        timeoutMessage: 'Desktop chat snapshot timed out.'
      })
    )
  )
  // A pairing can be replaced while a window is answering.
  const current = await pairedHost(host.environmentId)
  if (current.pairingRevision !== host.pairingRevision) {
    throw new AgentConversationRefusal(CODES.unavailable, 'Pairing changed during the read.')
  }
  const agents = replies.flatMap((reply) => reply.agents)
  if (
    sessionId &&
    (agents.length !== 1 || agents[0].orcaSessionId !== sessionId || !agents[0].entries?.length)
  ) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      'No unique, readable desktop snapshot for that chat. The desktop may have restarted or evicted its messages.'
    )
  }
  return {
    source: 'desktop-cache',
    environmentId: host.environmentId,
    stale: true,
    limited: true,
    agents
  }
}
