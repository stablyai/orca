// Require structured.v1 across every agentSession method before exposing journals or mutations,
// except rename, which also admits rename-only clients (requireRenameStructuredHost).
// Legacy tab restore may still install the host for fallback rows; that never admits agentSession calls.

import { assertBotGroupSessionAccess } from '../../../../../bots/groups/bot-group-session-access'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
  AGENT_SESSION_SIDEBAR_THREADS_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCaller } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { rpcCallerOperationKey } from '../../../callers/rpc-caller-identity'
import { structuredAgentSessionHostRefusal } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import {
  createSupportFollowsHostSetting,
  clientReadsStructuredSessionAgent,
  isStructuredNativeChatDefaultFor,
  supportsStructuredAgentSessions
} from '../structured-agent-session-policy'

/** In-process callers share the host build; remote callers must advertise structured-session support. */
export function supportsStructuredSessions(ctx: RpcContext): boolean {
  return supportsStructuredAgentSessions(ctx)
}

export function requireStructuredCapability(ctx: RpcContext): void {
  if (!supportsStructuredSessions(ctx)) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'clientCapabilityMissing'
    })
  }
}

export function requireStructuredAgentAudience(ctx: RpcContext, agent: string): void {
  requireStructuredCapability(ctx)
  if (!clientReadsStructuredSessionAgent(ctx, agent)) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'clientCapabilityMissing'
    })
  }
}

/** Only createSupport consults launch preference for legacy mode pickers, preserving their terminal-fallback refusal.
 *  A resume preflight already asks for a chat, so the host's launch default has no say in it. */
export function requireStructuredCreateSupportAdmission(
  ctx: RpcContext,
  agent?: string,
  explicitChat = false
): void {
  requireStructuredAgentAudience(ctx, agent ?? '')
  if (
    !explicitChat &&
    createSupportFollowsHostSetting(ctx) &&
    !isStructuredNativeChatDefaultFor(ctx.runtime.parts.host, agent ?? '')
  ) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'clientCapabilityMissing'
    })
  }
}

export function requireStructuredHost(ctx: RpcContext, agent?: string): StructuredAgentSessionHost {
  requireStructuredAgentAudience(ctx, agent ?? '')
  return requireHostOrRefusal()
}

export function requireStructuredSessionHost(
  ctx: RpcContext,
  sessionId: string,
  readOnly = false
): StructuredAgentSessionHost {
  if (!readOnly) {
    assertBotGroupSessionAccess(ctx.runtime, sessionId)
  }
  const host = requireStructuredHost(ctx)
  requireStructuredAgentAudience(ctx, host.reads.sessionAgent(sessionId) ?? '')
  return host
}

/** The same session gates as requireStructuredSessionHost, for a read that must never build or
 *  rebuild a host: null when none is installed (cold, stopping, or refused at open). */
export function installedStructuredSessionHost(
  ctx: RpcContext,
  sessionId: string
): StructuredAgentSessionHost | null {
  assertBotGroupSessionAccess(ctx.runtime, sessionId)
  requireStructuredAgentAudience(ctx, '')
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  requireStructuredAgentAudience(ctx, host.reads.sessionAgent(sessionId) ?? '')
  return host
}

/** Close/cancel/unsubscribe/release check wire capability and host only; new-work admission conditions must never strand already-owned children. */
export function requireStructuredCleanupHost(ctx: RpcContext): StructuredAgentSessionHost {
  requireStructuredCapability(ctx)
  return requireHostOrRefusal()
}

/** Return the host or its failure, including journal-open refusal; this process cannot stop children it never started. */
function requireHostOrRefusal(): StructuredAgentSessionHost {
  const host = getStructuredAgentSessionHost()
  if (host) {
    return host
  }
  throw (
    structuredAgentSessionHostRefusal() ??
    agentSessionRefusalError('structured_agent_session_unsupported', { reason: 'hostDisabled' })
  )
}

/** Build lazily before durable-record reads, including chats at rest after restart. */
export async function ensureStructuredHostInstalled(
  ctx: RpcContext,
  agent?: string
): Promise<void> {
  if (agent) {
    requireStructuredAgentAudience(ctx, agent)
  }
  // Check capability before observable host installation.
  if (!supportsStructuredSessions(ctx)) {
    return
  }
  if (getStructuredAgentSessionHost()) {
    return
  }
  await ctx.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
}

/** The host for a read, built first when this process has none: the read RPCs share this one. */
export async function requireInstalledStructuredHost(
  ctx: RpcContext,
  sessionId?: string,
  readOnly = false
): Promise<StructuredAgentSessionHost> {
  await ensureStructuredHostInstalled(ctx)
  return sessionId
    ? requireStructuredSessionHost(ctx, sessionId, readOnly)
    : requireStructuredHost(ctx)
}

/** Naming reads no journal, so a paired runtime client that asked only to rename chats (the CLI) may. */
export async function requireRenameStructuredHost(
  ctx: RpcContext,
  sessionId: string
): Promise<StructuredAgentSessionHost> {
  if (
    supportsStructuredSessions(ctx) ||
    ctx.clientKind !== 'runtime' ||
    !ctx.clientCapabilities?.includes(AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY)
  ) {
    return requireInstalledStructuredHost(ctx, sessionId)
  }
  assertBotGroupSessionAccess(ctx.runtime, sessionId)
  if (!getStructuredAgentSessionHost()) {
    await ctx.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  return requireHostOrRefusal()
}

/** Sidebar chat list/archive/unarchive reads no journal, blocks plugins, and admits local or paired CLI callers. */
export async function requireSidebarChatHost(
  ctx: RpcContext,
  sessionId?: string
): Promise<StructuredAgentSessionHost> {
  if (ctx.plugin) {
    throw new InvalidArgumentError('Plugins cannot list or archive sidebar chats.')
  }
  const pairedCliAllowed =
    ctx.clientKind === 'runtime' &&
    (ctx.clientCapabilities?.includes(AGENT_SESSION_SIDEBAR_THREADS_RUNTIME_CAPABILITY) === true ||
      ctx.clientCapabilities?.includes(AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY) === true)
  if (!supportsStructuredSessions(ctx) && !pairedCliAllowed) {
    return requireInstalledStructuredHost(ctx, sessionId)
  }
  if (sessionId) {
    assertBotGroupSessionAccess(ctx.runtime, sessionId)
  }
  if (!getStructuredAgentSessionHost()) {
    await ctx.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  return requireHostOrRefusal()
}

/** Persist/share proven paired device id, never clientId bearer credentials (for example, who answered a prompt). */
export function structuredCallerFor(ctx: RpcContext): StructuredAgentSessionCaller {
  return {
    clientKind: ctx.clientKind,
    telemetryOwnerKey:
      ctx.caller?.kind === 'paired-device'
        ? ctx.clientKind === 'runtime'
          ? ctx.caller.deviceId
          : ctx.clientKind === 'mobile'
            ? ctx.pairedDeviceParentId
            : undefined
        : undefined,
    userClient:
      ctx.caller?.kind === 'desktop'
        ? 'desktop'
        : ctx.caller?.kind === 'paired-device'
          ? ctx.clientKind === 'mobile'
            ? 'mobile'
            : ctx.clientKind === 'runtime'
              ? 'desktop'
              : undefined
          : undefined,
    callerKey:
      ctx.caller?.kind === 'paired-device'
        ? rpcCallerOperationKey(ctx.caller)
        : ctx.clientId?.trim() || `trusted-local:${ctx.clientKind ?? 'runtime'}`
  }
}

/** A message picked for another agent switches the chat to it, so this client must use it too. */
export function structuredSendCallerFor(ctx: RpcContext): StructuredAgentSessionCaller {
  return {
    ...structuredCallerFor(ctx),
    readsAgent: (agent) => clientReadsStructuredSessionAgent(ctx, agent)
  }
}
