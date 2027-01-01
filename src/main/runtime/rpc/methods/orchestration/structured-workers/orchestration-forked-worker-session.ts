import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { savedChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  isAgentSessionCreateAdmissionRefusal,
  isDefinitiveAgentSessionCreateRefusal
} from '#shared/agent-session/failures/agent-session-definitive-refusal'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import { normalizeAgentSessionConversationName } from '#shared/agent-session/conversation-naming/agent-session-conversation-name'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { narrowStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { AgentConversationCopySourceMissingError } from '../../../../../native-chat/conversation-adoption/agent-conversation-copy-error'
import {
  attachFingerprintFields,
  type AgentSessionAttachParams
} from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../agent-session/installation/structured-agent-runtime-metadata'
import { requireUnownedStructuredAgentSessionAdoption } from '../../../../agent-session/ownership/structured-agent-session-create-adoption'
import { agentSessionRecordShownName } from '../../../../agent-session/records/agent-session-record-shown-name'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerHostScope,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation,
  type StructuredWorkerIdentity
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { commitStructuredAgentSessionCreate } from '../../structured-sessions/creation/structured-agent-session-create'
import {
  workerChatPermissionMode,
  workerChatPermissionSupport,
  type CoordinatorChatPermission
} from '../worker/start/worker-chat-permission'
import {
  hasPendingForkContextTransition,
  type ForkCurrentSource
} from '../worker/start/fork/worker-fork-current-source'
import type { WorkerEffect } from '../worker/start/placement/worker-placement-topology'
import {
  discardStructuredWorkerSession,
  ensureStructuredWorkerSessionBinding,
  seedListedAntigravityFamily,
  stampWorkerChat,
  structuredCreateMayHaveCommitted
} from './orchestration-structured-worker-session'

function buildForkedChildOptions(args: {
  sourceRecord: AgentSessionRecord
  parentPermission: CoordinatorChatPermission | undefined
  launchPreferences: AgentLaunchPreferences | undefined
  settings: ReturnType<
    ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>['getSettings']
  >
}): Record<string, string> | undefined {
  const { sourceRecord, parentPermission, launchPreferences, settings } = args
  const overrides = narrowStructuredLaunchSeedOptions(launchPreferences)
  const merged: Record<string, string> = { ...sourceRecord.options, ...overrides }
  const support = workerChatPermissionSupport(sourceRecord.provider)
  if (support) {
    const inheritedMode =
      workerChatPermissionMode(parentPermission, sourceRecord.provider, settings) ??
      savedChatPermissionMode(support, sourceRecord.permissionMode)
    merged[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] = savedChatPermissionMode(support, inheritedMode)
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

const DEFINITIVE_FORK_CREATE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'structured_agent_session_unsupported',
  'agent_session_operation_invalid',
  'agent_session_operation_expired',
  'agent_session_operation_capacity',
  'agent_session_operation_conflict',
  'agent_session_identity_required',
  'agent_session_conflict',
  'agent_session_checkpoint_stale'
])

function isDefinitiveForkCreateRefusal(refusal: AgentSessionWireRefusal): boolean {
  return (
    refusal.createAttemptRefusedBeforeCommit === true ||
    isDefinitiveAgentSessionCreateRefusal(refusal.code) ||
    isAgentSessionCreateAdmissionRefusal(refusal) ||
    DEFINITIVE_FORK_CREATE_REFUSAL_CODES.has(refusal.code)
  )
}

async function cleanupUnadoptedProviderCopy(
  copied: { providerSessionId: string; filePath?: string },
  sessionId: string
): Promise<void> {
  if (!copied.filePath) {
    return
  }
  await rm(copied.filePath, { force: true }).catch((cleanupError: unknown) => {
    console.warn(
      '[orchestration] failed to remove unadopted forked provider transcript',
      sessionId,
      copied.filePath,
      cleanupError
    )
  })
}

async function copySourceConversation(args: {
  host: StructuredAgentSessionHost
  source: ForkCurrentSource
  childSessionId: string
}) {
  const { host, source, childSessionId } = args
  // Serialize with the source session's mutation lane so a rewind or clear cannot race the snapshot copy.
  return host.withForkSourceAdmission(source.sourceSessionId, async () => {
    const sourceRecord = host.deps.store.requireWritableRecord(source.sourceSessionId)
    if (hasPendingForkContextTransition(sourceRecord)) {
      throw new OrchestrationError(
        'capability_unsupported',
        'The calling worker has a pending clear or rewind transition and cannot be forked yet. No effects were applied.',
        { effectsApplied: false, reason: 'context_transition_pending' }
      )
    }
    const { head, pendingClear } = activeProviderContext(sourceRecord)
    const metadata = structuredAgentRuntimeMetadata(sourceRecord.provider)
    const providerSessionId =
      head && metadata ? metadata.sessionHistory.rowSessionId(head) : undefined
    if (!head || pendingClear || !metadata || !providerSessionId?.trim()) {
      throw new OrchestrationError(
        'capability_unsupported',
        'The calling worker no longer has an active provider conversation to fork.'
      )
    }
    const copyConversation = host.deps.adapter.copyConversation
    if (!copyConversation) {
      throw new OrchestrationError(
        'capability_unsupported',
        `Native session forking is unavailable for ${sourceRecord.provider} on this host.`
      )
    }
    const title = normalizeAgentSessionConversationName(
      agentSessionRecordShownName(host.deps.store, sourceRecord) ||
        defaultAgentChatLabel(sourceRecord.provider)
    )!
    let accountHome: AgentSessionAccountHome = source.accountHome
    const runCopy = () =>
      copyConversation({
        record: sourceRecord,
        title,
        identity: {
          sessionId: sourceRecord.sessionId,
          workspaceId: sourceRecord.location.workspaceId,
          hostId: sourceRecord.location.executionHostId,
          agent: sourceRecord.provider,
          providerHandle: head.handle
        },
        targetSessionId: childSessionId,
        providerSessionId,
        accountHome
      })
    const copy = await runCopy().catch((error: unknown) => {
      if (
        !source.fallbackAccountHome ||
        accountHome === source.fallbackAccountHome ||
        !(error instanceof Error && error.cause instanceof AgentConversationCopySourceMissingError)
      ) {
        throw error
      }
      accountHome = source.fallbackAccountHome
      return runCopy()
    })
    if (!copy.sessionId.trim() || copy.sessionId === providerSessionId) {
      throw new OrchestrationError(
        'capability_unsupported',
        `${sourceRecord.provider} did not return an independent forked session.`
      )
    }
    const providerHandle = {
      transport: metadata.definition.handleTransport,
      agent: sourceRecord.provider,
      nativeId: metadata.transcriptImport?.handleNamesTranscript ? copy.filePath! : copy.sessionId,
      ...(copy.resumeCursor ? { resumeCursor: copy.resumeCursor } : {})
    }
    return { sourceRecord, title, copy, accountHome, providerHandle }
  })
}

/** Forks the calling worker's native structured session into a distinct child worker session. */
export async function createForkedStructuredWorkerSession(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  dispatchId: string
  source: ForkCurrentSource
  parentPermission: CoordinatorChatPermission | undefined
  launchPreferences?: AgentLaunchPreferences
  effects: WorkerEffect[]
  person: NewChatTabPerson
}): Promise<{
  identity: StructuredWorkerIdentity
  host: StructuredAgentSessionHost
  fence: number
  options?: Readonly<Record<string, string>>
}> {
  const { runtime, worktreeId, dispatchId, source, parentPermission, launchPreferences, effects } =
    args
  const sessionId = randomUUID()
  const identity = structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId,
    agent: source.provider,
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    worktreeId,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  let host: StructuredAgentSessionHost | null = null
  let created: Awaited<ReturnType<typeof commitStructuredAgentSessionCreate>> | undefined
  let commitAttempted = false
  let copiedArtifact: { providerSessionId: string; filePath?: string } | undefined
  try {
    await stampWorkerChat(runtime, worktreeId, sessionId, dispatchId)
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    host = getStructuredAgentSessionHost()
    if (!host) {
      throw new OrchestrationError(
        'agent_unconfigured',
        'Structured agent sessions are unavailable on this runtime.'
      )
    }
    const { sourceRecord, title, copy, accountHome, providerHandle } = await copySourceConversation(
      {
        host,
        source,
        childSessionId: sessionId
      }
    )
    copiedArtifact = {
      providerSessionId: copy.sessionId,
      ...(copy.filePath ? { filePath: copy.filePath } : {})
    }
    requireUnownedStructuredAgentSessionAdoption({
      host,
      agent: sourceRecord.provider,
      providerSessionId: copy.sessionId,
      selfSessionId: sessionId
    })
    const settings = runtime.parts.host.requireStore().getSettings()
    const options = buildForkedChildOptions({
      sourceRecord,
      parentPermission,
      launchPreferences,
      settings
    })
    const envelope = {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    }
    const baseAttach: AgentSessionAttachParams = {
      envelope,
      location: sourceRecord.location,
      provider: sourceRecord.provider,
      agent: sourceRecord.provider,
      accountHome,
      runtimeKind: 'native',
      ...(options ? { options } : {}),
      ...(sourceRecord.launchArgs ? { launchArgs: [...sourceRecord.launchArgs] } : {}),
      forkedFrom: {
        sessionId: sourceRecord.sessionId,
        itemId: '',
        childBoundary: { kind: 'start' },
        plainName: true,
        pinnedAccountHome: true,
        ...(source.pinnedAccountId !== undefined
          ? { pinnedAccountId: source.pinnedAccountId }
          : {}),
        ...(source.pinnedConfigDir !== undefined
          ? { pinnedConfigDir: source.pinnedConfigDir }
          : {}),
        ...(copy.sourceKeepsSchedules ? { sourceKeepsSchedules: true as const } : {})
      },
      adopt: {
        providerHandle,
        conversationName: title,
        skipTranscriptImport: true
      }
    }
    const payloadFingerprint = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId,
      fields: attachFingerprintFields(baseAttach)
    })
    const attachParams: AgentSessionAttachParams = {
      ...baseAttach,
      envelope: { ...envelope, payloadFingerprint }
    }
    commitAttempted = true
    created = await commitStructuredAgentSessionCreate({
      runtime,
      caller: { callerKey: structuredPointerCallerKey(dispatchId) },
      prepared: {
        host,
        attachParams,
        ...(source.launchDirectory ? { hostLaunchDirectory: source.launchDirectory } : {}),
        tab: { workspaceId: sourceRecord.location.workspaceId, agent: sourceRecord.provider },
        atRest: {}
      },
      activate: false,
      person: args.person
    })
    if (!created.ok) {
      const definitive = isDefinitiveForkCreateRefusal(created.refusal)
      throw new OrchestrationError(
        'agent_unconfigured',
        `The forked ${source.provider} session for this worker was refused: ${created.refusal.message}`,
        definitive ? undefined : { unconfirmedCopy: copiedArtifact }
      )
    }
    const record = host.deps.store.requireWritableRecord(sessionId)
    if (!record || !structuredWorkerHostScope(record.location)) {
      throw new OrchestrationError(
        'agent_unconfigured',
        'A structured worker must run on the local execution host outside WSL.'
      )
    }
    const seededOptions = await seedListedAntigravityFamily(host, record)
    ensureStructuredWorkerSessionBinding(identity)
    effects.push({
      kind: 'terminal',
      role: 'agent',
      action: 'created',
      id: identity.handle,
      sessionId: identity.sessionId,
      surface: 'background'
    })
    return { identity, host, fence: created.value.fence, options: seededOptions }
  } catch (error) {
    structuredWorkerIdentities.forget(identity.handle)
    const definitivelyUnadopted =
      copiedArtifact !== undefined &&
      (!commitAttempted ||
        (created !== undefined &&
          !created.ok &&
          isDefinitiveForkCreateRefusal(created.refusal) &&
          (host?.deps.store.getRecord(sessionId) ?? null) === null))
    if (definitivelyUnadopted && copiedArtifact) {
      await cleanupUnadoptedProviderCopy(copiedArtifact, sessionId)
    } else if (copiedArtifact && !created?.ok) {
      console.warn('[orchestration] preserving unconfirmed forked provider copy for recovery', {
        dispatchId,
        sessionId,
        provider: source.provider,
        ...copiedArtifact
      })
    }
    if (commitAttempted && structuredCreateMayHaveCommitted(created)) {
      await discardStructuredWorkerSession(sessionId, runtime)
    }
    throw error
  }
}
