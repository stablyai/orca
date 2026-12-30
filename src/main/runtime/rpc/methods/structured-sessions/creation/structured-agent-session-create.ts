import { cleanupGate, cleanupTarget } from '../../../../../workspaces/removal/cleanup-gate'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { withCreateTabPerson, type ChatAuthor } from './structured-agent-session-create-tab-person'
import type { StructuredSessionSurface } from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { seededPermissionMode } from '../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
// Resolve the host launch identity, then commit an at-rest create or the compatible acquired path.

import { assertAgentPromptRequestActive } from '../../../../terminal/input/agent-prompt-signals'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  refuse,
  agentSessionRefusalError,
  AgentSessionRefusalError
} from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../../../shared/agent-session/agent-session-wire'
import { attachFingerprintFields } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCaller } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type {
  StructuredAgentSessionResumeSource,
  StructuredAgentSessionFirstMessage
} from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import '../../../../../native-chat/agent-session-wire/options/structured-agent-session-options-read'
import { structuredAgentSessionOptionOverridesRefusal } from '../../../../../native-chat/agent-session-wire/options/structured-agent-session-option-intent'
import type { StructuredAgentSessionCreateOptions } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-create'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  captureStructuredAgentCliSource,
  type StructuredAgentCliSourceEvidence
} from '../../../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveUncommittedStructuredCreate } from './structured-agent-session-precommit-refusal'
import { structuredAgentSessionClosedBeforeCreate } from './structured-agent-session-close-before-create'
import type { ChatTabPlacement } from '../../../../session-tabs/chat/agent-session-tab-layout'
import { captureDesktopBrowserBridgeSessionCreatePin } from '../../../../desktop-browser-bridge/desktop-browser-bridge-requester'

export type PreparedStructuredAgentSessionCreate = {
  host: StructuredAgentSessionHost
  attachParams: AgentSessionAttachParams
  hostLaunchDirectory?: string
  catalogModels?: StructuredAgentSessionCreateOptions['catalogModels']
  /** Null when the caller supplied its own location; only a resolved worktree publishes a tab. */
  tab: { workspaceId: string; agent: StructuredAgentId } | null
  /** Absent for older clients and provider-dependent in-process callers. */
  atRest?: StructuredAgentSessionCreateOptions
}

export { structuredAgentSessionCreateIntentFingerprint } from './structured-agent-session-create-intent'
import { structuredAgentSessionCreateIntentFingerprint } from './structured-agent-session-create-intent'

/** Run throwing pre-commit work inside resolveUncommittedStructuredCreate so clients receive a no-effects refusal. */
export async function prepareStructuredAgentSessionCreateForWorktree(args: {
  runtime: OrcaRuntimeService
  seedSource?: 'chat' | 'configured'
  /** Installs the host lazily; called at the same point the RPC handler always installed it. */
  ensureHost: () => Promise<StructuredAgentSessionHost>
  envelope: AgentSessionMutationEnvelope
  worktree: string
  agent: StructuredAgentId
  caller: StructuredAgentSessionCaller
  forkFrom?: { sessionId: string; throughItemId: string }
  resumeFrom?: StructuredAgentSessionResumeSource
  structuredAgentCliSourceEvidence?: StructuredAgentCliSourceEvidence
  /** Explicit picks override seed keys at rest; acquired in-process launches replace the seed. */
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  /** Use the caller-reserved tab id at publication; absent, derive the legacy id. Keep it outside launch fingerprints. */
  tabId?: string
  firstMessage?: StructuredAgentSessionFirstMessage
  atRest?: boolean
  userConversationName?: string
  beforeFirstMessage?: () => void | Promise<void>
  beforeDelivery?: () => boolean
}): Promise<PreparedStructuredAgentSessionCreate> {
  const fork = args.forkFrom
  if (fork && (args.resumeFrom || args.options || args.optionsMode || args.atRest !== true)) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  const structuredAgentCliSourceEvidence =
    args.structuredAgentCliSourceEvidence ??
    (args.resumeFrom?.cliSource
      ? captureStructuredAgentCliSource(
          () => args.runtime.parts.agents.getAgentProviderSessionRows(),
          args.resumeFrom.cliSource,
          (source) => args.runtime.parts.chatHost.getStructuredAgentCliSourceRoute(source)
        )
      : undefined)
  // Adoption replay may need the record loaded from disk before source discovery can be skipped.
  let host = args.resumeFrom || args.forkFrom ? await args.ensureHost() : null
  const resolved = await args.runtime.parts.chatHost.resolveStructuredAgentSessionCreateIntent({
    seedSource: args.seedSource,
    envelope: args.envelope,
    worktree: args.worktree,
    agent: args.agent,
    callerKey: args.caller.callerKey,
    structuredAgentCliSourceEvidence,
    ...(args.resumeFrom ? { resumeFrom: args.resumeFrom } : {}),
    ...(args.forkFrom ? { forkFrom: args.forkFrom } : {})
  })
  const attachFingerprint = computeAgentSessionPayloadFingerprint({
    method: 'agentSession.attach',
    sessionId: args.envelope.sessionId,
    fields: attachFingerprintFields({ ...resolved, envelope: args.envelope })
  })
  host ??= await args.ensureHost()
  const priorOperation =
    args.atRest === undefined
      ? null
      : host.deps.store.getOperationRow(args.caller.callerKey, args.envelope.clientOperationId)
  // A capability update cannot change the contract of an already-recorded create.
  const legacyReplay =
    args.firstMessage === undefined &&
    args.options === undefined &&
    priorOperation?.fingerprint === attachFingerprint
  const atRest =
    args.atRest !== undefined &&
    (priorOperation?.fingerprint === args.envelope.payloadFingerprint ||
      (args.atRest === true && !legacyReplay))
  const hostFingerprint = atRest ? args.envelope.payloadFingerprint : attachFingerprint
  if (atRest && args.options) {
    const refusal = structuredAgentSessionOptionOverridesRefusal(
      host.deps.agents,
      args.agent,
      args.options
    )
    if (refusal) {
      throw new AgentSessionRefusalError(refusal)
    }
  }
  const { agent: _agent, provider: _provider, hostLaunchDirectory, ...resolvedAttach } = resolved
  // Fingerprint explicit picks, never replay-varying defaults; explicit options replace saved seeds, while permission default stays chat-owned.
  const overlays = atRest
    ? args.optionsMode !== 'replace-model-selection'
    : Object.keys(args.options ?? {}).every((id) => id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  const picked = args.options
    ? overlays
      ? { ...resolved.options, ...args.options }
      : { ...seededPermissionMode(resolved.options), ...args.options }
    : resolved.options
  return {
    host,
    ...(hostLaunchDirectory ? { hostLaunchDirectory } : {}),
    attachParams: {
      ...resolvedAttach,
      ...(picked ? { options: picked } : {}),
      ...(args.tabId ? { surfaceTabId: args.tabId } : {}),
      provider: resolved.provider,
      agent: resolved.agent,
      envelope: { ...args.envelope, payloadFingerprint: hostFingerprint }
    },
    ...(atRest
      ? {
          atRest: {
            firstMessage: args.firstMessage,
            userConversationName: args.userConversationName,
            beforeFirstMessage: args.beforeFirstMessage,
            beforeDelivery: args.beforeDelivery
          }
        }
      : {}),
    tab: { workspaceId: resolved.location.workspaceId, agent: resolved.agent }
  }
}

/** The commit half. Past `attach`, a failure no longer proves the session does not exist. */
export async function commitStructuredAgentSessionCreate(args: {
  runtime: OrcaRuntimeService
  caller: StructuredAgentSessionCaller
  prepared: PreparedStructuredAgentSessionCreate
  activate: boolean
  capture?: (surface: StructuredSessionSurface) => void
  /** This machine's window made the create and opens the chat's tab where it reserved it. */
  placedByWindow?: boolean
  /** Where the creating client opens the chat, in this host's ids. */
  tabPlacement?: ChatTabPlacement
  /** Whom the chat's tab is for, named by the creator: a client's create the caller's
   *  (`callerTabPerson`), a system create whom it starts the chat for. No one: no tab anywhere. */
  person: NewChatTabPerson
  /** A person's own create (a client's, a launch): whom it acts for is stamped as it is created.
   *  A bot's chat records its own; a worker's person is its Run's. */
  stampsActsFor?: true
  /** Whom a person's own create is by when not whose list it lands in (`chatAuthorOf`). */
  author?: ChatAuthor
}): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const prepared = withCreateTabPerson(args.runtime, args.prepared, args.person, args)
  const location = prepared.attachParams.location
  const leave = cleanupGate.admit(cleanupTarget(location.workspaceId, location.executionHostId))
  try {
    const tab = prepared.tab
    const tabPlace = {
      ...(args.capture ? { capture: args.capture } : {}),
      ...(args.placedByWindow ? { placedByWindow: true } : {}),
      ...(args.tabPlacement ? { placement: args.tabPlacement } : {})
    }
    const pin = captureDesktopBrowserBridgeSessionCreatePin(
      args.runtime,
      prepared.attachParams.envelope.sessionId
    )
    const hostOptions = {
      ...(prepared.hostLaunchDirectory
        ? { hostLaunchDirectory: prepared.hostLaunchDirectory }
        : {}),
      ...(prepared.catalogModels ? { catalogModels: prepared.catalogModels } : {})
    }
    if (prepared.atRest) {
      return await pin(
        prepared.host.create(args.caller, prepared.attachParams, {
          ...prepared.atRest,
          ...hostOptions,
          ...(tab
            ? {
                // A chat closed while it was being made gets no tab to show before main closes it.
                publishTab: () => {
                  const sessionId = prepared.attachParams.envelope.sessionId
                  const tableId =
                    prepared.attachParams.surfaceTabId ?? structuredAgentSessionTabId(sessionId)
                  args.capture?.({ tableId, presentation: { raw: null, saved: [] } })
                  if (structuredAgentSessionClosedBeforeCreate(sessionId)) {
                    return Promise.resolve()
                  }
                  return args.runtime.parts.chats.publishStructuredAgentSessionTab({
                    person: tab.person,
                    workspaceId: tab.workspaceId,
                    sessionId,
                    agent: tab.agent,
                    activate: args.activate,
                    ...tabPlace,
                    ...(prepared.attachParams.surfaceTabId
                      ? { tabId: prepared.attachParams.surfaceTabId }
                      : {})
                  })
                }
              }
            : {})
        })
      )
    }
    const result = await pin(prepared.host.attach(args.caller, prepared.attachParams, hostOptions))
    if (!result.ok || !prepared.tab) {
      return result
    }
    const surfaceTabId =
      result.value.tabId ??
      prepared.attachParams.surfaceTabId ??
      structuredAgentSessionTabId(result.value.sessionId)
    args.capture?.({ tableId: surfaceTabId, presentation: { raw: null, saved: [] } })
    // A chat closed while it was being made gets no tab to show before main closes it.
    if (structuredAgentSessionClosedBeforeCreate(result.value.sessionId)) {
      return result
    }
    try {
      await args.runtime.parts.chats.publishStructuredAgentSessionTab({
        person: prepared.tab.person,
        workspaceId: prepared.tab.workspaceId,
        sessionId: result.value.sessionId,
        agent: prepared.tab.agent,
        activate: args.activate,
        ...tabPlace,
        ...(surfaceTabId ? { tabId: surfaceTabId } : {})
      })
    } catch (error) {
      prepared.host.deps.logger.warn('publishing the tab of a created chat failed', {
        scope: 'create-tab-publication',
        sessionId: result.value.sessionId,
        error
      })
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_unknown',
          { reason: 'tabUnconfirmed' },
          'The chat may have been created, but its tab could not be confirmed.'
        )
      }
    }
    // Read after publishing, which is what gives the chat its tab.
    const tabId = prepared.host.tabs.getSessionTabId?.(result.value.sessionId)
    return tabId ? { ...result, value: { ...result.value, tabId } } : result
  } finally {
    leave()
  }
}

export async function createStructuredAgentSessionForWorktree(args: {
  runtime: OrcaRuntimeService
  ensureHost: () => Promise<StructuredAgentSessionHost>
  caller: StructuredAgentSessionCaller
  envelope: AgentSessionMutationEnvelope
  worktree: string
  agent: StructuredAgentId
  activate: boolean
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  tabId?: string
  tabPlacement?: ChatTabPlacement
  /** Create without starting the agent; its first message starts it. */
  atRest?: true
  /** Whom the chat's tab is for, decided by the creator (`commitStructuredAgentSessionCreate`). */
  person: NewChatTabPerson
  stampsActsFor?: true
  author?: ChatAuthor
  firstMessage?: StructuredAgentSessionFirstMessage
  signal?: AbortSignal
  userConversationName?: string
  beforeFirstMessage?: () => void | Promise<void>
  beforeDelivery?: () => boolean
}): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  // An at-rest create's ledger row is keyed by its intent, as a client's create is.
  const envelope = args.atRest
    ? { ...args.envelope, payloadFingerprint: structuredAgentSessionCreateIntentFingerprint(args) }
    : args.envelope
  const { signal, beforeDelivery } = args
  // An aborted launch also withdraws the opening message once founding is under way.
  const deliverable = signal
    ? () => !signal.aborted && (beforeDelivery?.() ?? true)
    : beforeDelivery
  const prepared = await resolveUncommittedStructuredCreate(
    () =>
      prepareStructuredAgentSessionCreateForWorktree({
        ...args,
        envelope,
        ...(deliverable ? { beforeDelivery: deliverable } : {})
      }),
    args.agent
  )
  if ('refusal' in prepared) {
    return { ok: false, refusal: prepared.refusal }
  }
  assertAgentPromptRequestActive(args.signal)
  // Commit reads only its own fields from the rest.
  return commitStructuredAgentSessionCreate({ ...args, prepared, person: args.person })
}
