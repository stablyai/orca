import { structuredAgentRuntimeMetadata } from '../../../../agent-session/installation/structured-agent-runtime-metadata'
import { isHostShuttingDown } from '../../../../../host/host-shutdown-state'
import type { StructuredSessionSurface } from '../../../../agent-session/lifecycle/structured-agent-session-close'
import {
  callerTabPerson,
  homeTabListOf,
  selectsInList
} from '../../../../../bots/team-share/teammate-rules'
import { withAttachPerson } from './structured-agent-session-create-tab-person'
import { chatAuthorOf } from '../../../../../bots/team-share/bot-share-chats'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { z } from 'zod'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { withoutAgentDefaultModelConsent } from '#shared/agent-session/options/selection/agent-default-model-consent'
import {
  grantAgentDefaultModelConsent,
  withdrawAgentDefaultModelConsent
} from '../../../../../native-chat/agent-session-wire/options/agent-default-model-consents'
import { agentSessionFingerprintConflict } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { RpcContext } from '../../../core'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { canConsentToStructuredAgentDefaultModel } from '../structured-agent-session-policy'
import {
  ensureStructuredHostInstalled as ensureHostInstalled,
  requireStructuredHost as requireHost,
  requireStructuredAgentAudience,
  requireStructuredCreateSupportAdmission,
  structuredCallerFor as callerFor
} from './structured-agent-session-gate'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type {
  AttachParams,
  CreateSupportParams,
  CreateParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from './structured-agent-session-create'
import {
  resolveUncommittedStructuredCreate,
  rethrowWslOfflineCoded
} from './structured-agent-session-precommit-refusal'
import { expectingCreatorToReadPromptSuggestions } from './structured-agent-session-creator-reads'
import { projectReceiptDeviceAttach } from '../subscriptions/structured-agent-session-receipt-devices'
import {
  structuredAgentSessionClosedBeforeCreate,
  structuredAgentSessionClosedBeforeCreateRefusal
} from './structured-agent-session-close-before-create'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** Attach-shaped requests bypass workspace create-support; ask the execution host directly so client-supplied locations cannot forge support. */
async function resolveClientSuppliedAttach(params: z.infer<typeof AttachParams>, ctx: RpcContext) {
  await ensureHostInstalled(ctx, params.agent)
  const host = requireHost(ctx, params.agent)
  if (!host.reads.supportsCreate(params.location, params.agent)) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'hostUnsupported'
    })
  }
  // Reservation applies options only to a record it creates, so an existing chat is never reseeded.
  const permissionMode = ctx.runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(
    params.agent
  )?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  const attachParams: AgentSessionAttachParams = {
    ...params,
    ...(permissionMode
      ? { options: { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } }
      : {})
  }
  return { host, attachParams }
}

export async function attachClientSuppliedLocation(
  params: z.infer<typeof AttachParams>,
  ctx: RpcContext
): Promise<unknown> {
  const { host, attachParams } = await resolveClientSuppliedAttach(params, ctx)
  const workspaceId = attachParams.location.workspaceId
  const person = callerTabPerson(ctx.callerScope)
  const attach = withAttachPerson(
    ctx.runtime,
    attachParams,
    workspaceId,
    person,
    true,
    chatAuthorOf(ctx.callerScope)
  )
  return projectReceiptDeviceAttach(await host.attach(callerFor(ctx), attach), ctx)
}

export async function handleStructuredAgentSessionCreate(
  params: z.infer<typeof CreateParams>,
  ctx: RpcContext,
  capture?: (surface: StructuredSessionSurface) => void
): Promise<RpcResultByMethod['agentSession.create']> {
  requireStructuredAgentAudience(ctx, params.agent)
  if (params.envelope.expectedRuntimeFence !== null) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  if ('worktree' in params && params.forkFrom) {
    await ensureHostInstalled(ctx, params.agent)
    return requireHost(ctx, params.agent).serializeCreateIntent(
      callerFor(ctx).callerKey,
      params.envelope,
      () => resolveAndCommitStructuredAgentSessionCreate(params, ctx, capture)
    )
  }
  return resolveAndCommitStructuredAgentSessionCreate(params, ctx, capture)
}

async function resolveAndCommitStructuredAgentSessionCreate(
  params: z.infer<typeof CreateParams>,
  ctx: RpcContext,
  capture?: (surface: StructuredSessionSurface) => void
): Promise<RpcResultByMethod['agentSession.create']> {
  let keepConsent = false
  let grantedConsent: { sessionId: string; model: string } | undefined
  try {
    // Before attach, return refusals instead of throwing so clients can distinguish no effects from unknown outcomes.
    const prepared = await resolveUncommittedStructuredCreate(async () => {
      if ('worktree' in params) {
        const conflict = agentSessionFingerprintConflict(
          params.envelope,
          structuredAgentSessionCreateIntentFingerprint(params)
        )
        if (conflict) {
          return { refusal: conflict }
        }
        const { params: create, consent } = withoutAgentDefaultModelConsent(params)
        const consentModel =
          consent !== undefined &&
          consent === create.options?.model &&
          canConsentToStructuredAgentDefaultModel(ctx)
            ? consent
            : undefined
        const prepared = await prepareStructuredAgentSessionCreateForWorktree({
          runtime: ctx.runtime,
          seedSource:
            params.resumeFrom || params.forkFrom || params.options?.model ? 'configured' : 'chat',
          ensureHost: async () => {
            await ensureHostInstalled(ctx, params.agent)
            return requireHost(ctx, params.agent)
          },
          envelope: params.envelope,
          worktree: params.worktree,
          agent: params.agent,
          caller: callerFor(ctx),
          structuredAgentCliSourceEvidence: ctx.structuredAgentCliSourceEvidence,
          ...(params.resumeFrom ? { resumeFrom: params.resumeFrom } : {}),
          ...(params.forkFrom ? { forkFrom: params.forkFrom } : {}),
          ...(params.tabId ? { tabId: params.tabId } : {}),
          ...(params.optionsMode ? { optionsMode: params.optionsMode } : {}),
          ...(create.options ? { options: create.options } : {}),
          ...(params.firstMessage ? { firstMessage: params.firstMessage } : {}),
          atRest: Boolean(
            consentModel ||
            params.forkFrom ||
            params.firstMessage ||
            ctx.clientCapabilities?.includes(AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY)
          )
        })
        if (consentModel && prepared.atRest) {
          prepared.atRest.beforeFounding = () => {
            grantAgentDefaultModelConsent(params.envelope.sessionId, consentModel)
            grantedConsent = { sessionId: params.envelope.sessionId, model: consentModel }
          }
        }
        return prepared
      }
      const { host, attachParams } = await resolveClientSuppliedAttach(params, ctx)
      return { host, attachParams, tab: null }
    }, params.agent)
    if ('refusal' in prepared) {
      return { ok: false, refusal: prepared.refusal }
    }
    try {
      // Nothing is created yet, so a close that came first refuses the create outright.
      if (structuredAgentSessionClosedBeforeCreate(params.envelope.sessionId)) {
        return { ok: false, refusal: structuredAgentSessionClosedBeforeCreateRefusal() }
      }
      const workspaceId = prepared.tab?.workspaceId
      const selects =
        workspaceId === undefined ||
        selectsInList(
          ctx.callerScope,
          homeTabListOf(
            callerTabPerson(ctx.callerScope),
            workspaceId,
            ctx.runtime.parts.bots.records.list()
          )
        )
      const created = await commitStructuredAgentSessionCreate({
        runtime: ctx.runtime,
        caller: callerFor(ctx),
        prepared: isPersonRpcCaller(ctx)
          ? expectingCreatorToReadPromptSuggestions(prepared)
          : prepared,
        activate: selects,
        person: callerTabPerson(ctx.callerScope),
        stampsActsFor: true,
        author: chatAuthorOf(ctx.callerScope),
        placedByWindow: ctx.caller?.kind === 'desktop',
        ...(capture ? { capture } : {}),
        ...('tabPlacement' in params && params.tabPlacement
          ? { tabPlacement: params.tabPlacement }
          : {})
      })
      keepConsent = created.ok
      if (created.ok && 'resumeFrom' in params && params.resumeFrom) {
        ctx.runtime.parts.stops.coordinatorPanes.handOverToChat(
          params.resumeFrom.providerSessionId,
          created.value.sessionId
        )
        // The terminal's thread row gives way to the chat that took its conversation over.
        ctx.runtime.parts.threads.dropAdoptedTerminals()
      }
      if (!selects && created.ok && workspaceId && ctx.pairedDeviceId) {
        await pickForCaller(ctx, workspaceId, created.value.sessionId)
      }
      return projectReceiptDeviceAttach(created, ctx)
    } finally {
      await prepared.attachParams.fork?.prepared.close()
    }
  } finally {
    if (!keepConsent && grantedConsent) {
      withdrawAgentDefaultModelConsent(grantedConsent.sessionId, grantedConsent.model)
    }
  }
}

/** The new chat, picked on the creator's own device alone (`selectsInList`). */
async function pickForCaller(
  ctx: RpcContext,
  workspaceId: string,
  sessionId: string
): Promise<void> {
  await ctx.runtime.parts.tabEdits
    .activateMobileSessionTab(`id:${workspaceId}`, `agent-session:${sessionId}`, undefined, {
      person: callerTabPerson(ctx.callerScope),
      navigation: 'caller',
      clientNavigationId: ctx.pairedDeviceId,
      notifyClients: true
    })
    // The chat is made; a tab its creator's device could not pick is only not shown there yet.
    .catch((error: unknown) => console.warn('[agent-session] picking a new chat failed:', error))
}

function resolveCreateSupport(params: z.infer<typeof CreateSupportParams>, ctx: RpcContext) {
  const options = { resumesConversation: params.resumeFrom !== undefined }
  const createSupportAt = (place: string | { repo: string }) =>
    ctx.runtime.parts.chatHost.getStructuredAgentSessionCreateSupport(place, params.agent, options)
  return createSupportAt(params.worktree).catch((error: unknown) => {
    // New-workspace pickers send path:<repo.path>, which is ambiguous across folder-project sessions.
    if (
      params.resumeFrom !== undefined ||
      !params.worktree.startsWith('path:') ||
      !hasRuntimeRpcErrorCode(error, 'selector_ambiguous')
    ) {
      throw error
    }
    return createSupportAt({ repo: params.worktree }).catch((fallbackError: unknown) => {
      throw hasRuntimeRpcErrorCode(fallbackError, 'selector_ambiguous') ||
        hasRuntimeRpcErrorCode(fallbackError, 'repo_not_found')
        ? error
        : fallbackError
    })
  })
}

export async function handleStructuredAgentSessionCreateSupport(
  params: z.infer<typeof CreateSupportParams>,
  ctx: RpcContext
): Promise<RpcResultByMethod['agentSession.createSupport'] & { installation?: never }> {
  requireStructuredCreateSupportAdmission(ctx, params.agent, params.resumeFrom !== undefined)
  // The installed release stays host-side: the reply keeps its released shape.
  const { installation: _installation, ...support } = await resolveCreateSupport(params, ctx).catch(
    rethrowWslOfflineCoded
  )
  if (support.supported && params.resumeFrom) {
    if (!structuredAgentRuntimeMetadata(params.agent)?.transcriptImport) {
      return { supported: false, reason: 'hostUnsupported' } as const
    }
    // Validate the handoff before the client closes the terminal or opens the chat.
    // Check active workers and live writers first so a refusal never reads or caches transcripts.
    await ctx.runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited(
      params.agent,
      params.resumeFrom.providerSessionId,
      params.resumeFrom.closingPaneKeys
    )
    if (params.resumeFrom.closingPaneKeys?.length) {
      // Only an installed host knows which chats were deleted.
      await ensureHostInstalled(ctx, params.agent)
    }
    await Promise.all([
      ctx.runtime.parts.chatHost.structuredResumeCheck.assertFolder(
        params.worktree,
        params.agent,
        params.resumeFrom.providerSessionId
      ),
      params.resumeFrom.closingPaneKeys?.length
        ? params.agent === 'antigravity'
          ? ctx.runtime.parts.chatHost.structuredResumeCheck.assertAntigravityTranscript(
              params.worktree,
              params.resumeFrom.providerSessionId,
              ctx.signal
            )
          : ctx.runtime.parts.chatHost.structuredResumeCheck.assertSavedConversationFound(
              params.worktree,
              params.agent,
              params.resumeFrom.providerSessionId
            )
        : undefined
    ])
    ctx.runtime.parts.stops.coordinatorPanes.expectReplacementChat(
      params.agent,
      params.resumeFrom.providerSessionId,
      params.resumeFrom.closingPaneKeys ?? []
    )
  }
  // Capability probes also come from Settings. Only a handoff signals launch intent.
  if (support.supported && params.resumeFrom && !isHostShuttingDown()) {
    void ctx.runtime.parts.host.openAgentSessionRecordStore().catch(() => {})
  }
  const seedOptions = support.supported
    ? ctx.runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(
        params.agent,
        params.resumeFrom ? 'configured' : 'chat'
      )
    : undefined
  return seedOptions ? { ...support, seedOptions } : support
}
