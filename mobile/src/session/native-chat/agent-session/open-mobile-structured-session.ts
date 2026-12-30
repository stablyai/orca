import type { ExpectedRuntimeSource } from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-envelope'
import { AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { BotLinkOpenTarget } from '../../../../../src/shared/bots/links/bot-link-open-target'
import {
  openStructuredAgentSession,
  structuredSessionOpenFailure,
  type StructuredSessionOpenResult,
  type StructuredSessionOpenSource,
  type StructuredSessionOpenTab,
  type StructuredSessionOpenTarget
} from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import { isStructuredAgentId } from '../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  structuredOpenLocation,
  structuredOpenParty,
  structuredOpenReveal,
  structuredOpenTabs
} from './mobile-structured-session-open-rpc'
import { sessionTabActivate } from '../../tabs/mobile-session-tab-write-operations'
import { groupList } from '../../../bots/bot-group-operations'
import {
  groupMemberSessionOfSource,
  groupRoomOfMemberSession,
  type MobileGroupRoomTarget
} from './mobile-group-member-room'
import { isBotGroupMemberSession } from '../../../../../src/shared/bots/groups/bot-group'
import { readWhileBotLinkConnected } from '../../../bots/links/bot-link-connection-read'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { chatPaneKey } from '../../../../../src/shared/agent-session/view/chat-pane-address'
import { worktreeIdentityKey } from '../../../../../src/shared/worktree/id'
import {
  hostStatusProbe,
  readProbedHostCapabilities
} from '../../../transport/connection/host-status-probe-operations'

/** The workspace client already carries executionHost; a single budget includes connect waits.
 *  A group member's chat comes back as its `room` and is never activated or revealed. */
export async function openMobileStructuredSession(args: {
  botLinkTarget?: BotLinkOpenTarget
  expectedRuntimeSource?: ExpectedRuntimeSource
  timeoutMs?: number
  onBeforeWrite?: () => void
  onFrameRefused?: () => void
  client: RpcClient
  source: StructuredSessionOpenSource
  current: () => boolean
  signal?: AbortSignal
  inventory?: { worktreeId: string; tabs: readonly StructuredSessionOpenTab[] }
  /** Ask capable hosts to preview a tabless background run locally without creating a desktop tab. */
  backgroundPreview?: boolean | 'probe'
}): Promise<StructuredSessionOpenResult | MobileGroupRoomTarget> {
  const deadline = Date.now() + (args.timeoutMs ?? 15_000)
  const generation = args.client.getGeneration?.()
  // A reset during inventory must not lead to activation or reveal on a replacement connection.
  let relayReset = false
  const current = () =>
    !relayReset &&
    !args.signal?.aborted &&
    args.current() &&
    args.client.getState() === 'connected' &&
    args.client.getGeneration?.() === generation &&
    Date.now() < deadline
  const stage = async <T>(
    request: (options: SendRequestOptions) => Promise<T>,
    onSend?: () => void
  ): Promise<T> => {
    if (!current()) {
      throw new Error('Opening no longer belongs to this view')
    }
    const timeoutMs = Math.min(5_000, deadline - Date.now())
    const reply = await readWhileBotLinkConnected(
      args.client,
      (signal) =>
        request({
          signal,
          timeoutMs,
          budgetSpansConnect: true,
          failWhenDisconnected: true,
          envelope: args.expectedRuntimeSource && {
            expectedRuntimeSource: args.expectedRuntimeSource
          },
          onFrameRefused: onSend && args.onFrameRefused,
          beforeSend: () => {
            if (!current() || signal.aborted) {
              throw new Error('Opening cancelled')
            }
            onSend?.()
          }
        }),
      { signal: args.signal, timeoutMs }
    )
    if ((args.botLinkTarget || args.source.kind === 'sender') && isRelayResetReply(reply)) {
      relayReset = true
    }
    if (!current()) {
      throw new Error('Opening cancelled')
    }
    return reply
  }
  const write = <T>(request: (options: SendRequestOptions) => Promise<T>) =>
    stage(request, args.onBeforeWrite)
  const openMemberRoom = async (sessionId: string) => {
    try {
      const reply = await stage((options) => groupList.request(args.client, undefined, options))
      return groupRoomOfMemberSession(reply, sessionId)
    } catch (error) {
      return current()
        ? ({ kind: 'failed', failure: structuredSessionOpenFailure(error) } as const)
        : ({ kind: 'superseded' } as const)
    }
  }
  const namedMember = groupMemberSessionOfSource(args.source)
  if (namedMember) {
    return openMemberRoom(namedMember)
  }
  const agent = args.source.kind === 'sender' ? args.source.fallback?.agent : args.source.agent
  if (agent && !isStructuredAgentId(agent)) {
    return {
      kind: 'failed',
      failure: { reason: 'unsupported', beforeEffects: true }
    } as const
  }
  const located: { member?: string } = {}
  const tabs = new Map<string, readonly StructuredSessionOpenTab[]>(
    args.inventory ? [[worktreeIdentityKey(args.inventory.worktreeId), args.inventory.tabs]] : []
  )
  const party = async (
    operation: typeof structuredOpenLocation | typeof structuredOpenParty,
    address: string,
    messageIds: readonly string[]
  ) => {
    const reply = await stage((options) =>
      operation.request(
        args.client,
        { address, ...(messageIds.length ? { messageIds: [...messageIds] } : {}) },
        options
      )
    )
    if (!reply.ok) {
      return structuredSessionOpenFailure(reply.error)
    }
    const found = operation.interpret(reply)
    if (
      args.botLinkTarget &&
      (found.location?.kind !== 'chat' ||
        found.location.sessionId !== args.botLinkTarget.sessionId ||
        found.location.worktreeId !== args.botLinkTarget.worktreeId)
    ) {
      return { reason: 'gone', beforeEffects: true } as const
    }
    if (found.location?.kind === 'chat' && isBotGroupMemberSession(found.location.sessionId)) {
      located.member = found.location.sessionId
      // Stops the open before any tab lookup or reveal; the room replaces this result below.
      return { reason: 'unknown', beforeEffects: true } as const
    }
    return found
  }
  const result = await openStructuredAgentSession(args.source, {
    current,
    locate: (address, messageIds) => party(structuredOpenLocation, address, messageIds),
    open: (address, messageIds) => party(structuredOpenParty, address, messageIds),
    tabs: (target) => tabs.get(worktreeIdentityKey(target.worktreeId)) ?? [],
    refresh: async (target) => {
      const reply = await stage((options) =>
        structuredOpenTabs.request(args.client, { worktree: `id:${target.worktreeId}` }, options)
      )
      if (!reply.ok) {
        throw Object.assign(new Error('Inventory refused'), reply.error)
      }
      const rows = structuredOpenTabs
        .interpret(reply)
        .tabs.flatMap((tab) =>
          tab.type === 'agent-session' && tab.sessionId
            ? [{ id: tab.id, sessionId: tab.sessionId, agent: tab.agent }]
            : []
        )
      tabs.set(worktreeIdentityKey(target.worktreeId), rows)
    },
    activate: async (tab, target) => {
      if (!isStructuredAgentId(tab.agent)) {
        throw Object.assign(new Error('Chat cannot render'), {
          code: 'structured_agent_session_unsupported'
        })
      }
      const reply = await write((options) =>
        sessionTabActivate.request(
          args.client,
          {
            worktree: `id:${target.worktreeId}`,
            tabId: tab.id,
            navigation: 'caller',
            notifyClients: false,
            intent: 'user',
            ...(args.botLinkTarget ? { botLinkTarget: args.botLinkTarget } : {})
          },
          options
        )
      )
      if (!reply.ok) {
        throw Object.assign(new Error('Activation refused'), reply.error)
      }
      return true
    },
    reveal: async (target) => {
      if (target.agent && !isStructuredAgentId(target.agent)) {
        return { reason: 'unsupported', beforeEffects: true }
      }
      let useBackgroundPreview = args.backgroundPreview === true
      if (args.backgroundPreview === 'probe') {
        try {
          const capabilities = readProbedHostCapabilities(
            await stage((options) => hostStatusProbe.request(args.client, undefined, options))
          )
          useBackgroundPreview =
            capabilities?.includes(AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY) ===
            true
        } catch {
          // Fall back to standard reveal if probing fails; never send an unproven strict param.
          useBackgroundPreview = false
        }
      }
      const reply = await write((options) =>
        structuredOpenReveal.request(
          args.client,
          {
            sessionId: target.sessionId,
            navigation: 'caller',
            ...(useBackgroundPreview ? { backgroundPreview: true } : {}),
            ...(args.botLinkTarget ? { botLinkTarget: args.botLinkTarget } : {})
          },
          options
        )
      )
      if (!reply.ok) {
        return structuredSessionOpenFailure(reply.error)
      }
      const result = structuredOpenReveal.interpret(reply)
      return result.ok
        ? {
            sessionId: result.sessionId,
            worktreeId: result.workspaceId,
            agent: result.agent,
            ...(result.tabless
              ? { tabless: true, tabId: `agent-session:${result.sessionId}` }
              : {}),
            ...(result.title ? { title: result.title } : {})
          }
        : structuredSessionOpenFailure(result.refusal)
    }
  })
  return located.member ? openMemberRoom(located.member) : result
}

function isRelayResetReply(reply: unknown): boolean {
  return (
    typeof reply === 'object' &&
    reply !== null &&
    'ok' in reply &&
    reply.ok === false &&
    'error' in reply &&
    typeof reply.error === 'object' &&
    reply.error !== null &&
    'code' in reply.error &&
    (reply.error.code === 'remote_runtime_unavailable' ||
      reply.error.code === 'runtime_source_mismatch')
  )
}

export function mobileStructuredSessionHref(
  hostId: string,
  target: StructuredSessionOpenTarget,
  workspaceName?: string | null
): string {
  const params = new URLSearchParams({
    paneKey: chatPaneKey(target.sessionId),
    ...(workspaceName ? { name: workspaceName } : {})
  })
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(target.worktreeId)}?${params.toString()}`
}
