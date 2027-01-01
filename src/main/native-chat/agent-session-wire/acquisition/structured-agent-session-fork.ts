import {
  admitStructuredAgentSessionFork,
  type StructuredAgentSessionForkInput
} from './structured-agent-session-fork-source'
import {
  agentPinsAccountHome,
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { agentSessionJournalProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { normalizeAgentSessionConversationName } from '../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { agentSessionRecordShownName } from '../../../runtime/agent-session/records/agent-session-record-shown-name'
import {
  AgentConversationCopyError,
  AgentConversationCopySourceMissingError,
  agentConversationCopyRefusal,
  AgentConversationNotCopiedError,
  isConversationCopyCancelledError
} from '../../conversation-adoption/agent-conversation-copy-error'
import { AgentCliInstallationError } from '../../agent-launch/agent-cli-installation-error'
import { acpAgentName } from '../../../acp/session/acp-structured-agent-definitions'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  isAgentSessionRefusalError,
  type AgentSessionRefusalError
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { requireUnownedStructuredAgentSessionAdoption } from '../../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import type { JournalSqlForkCopy } from '../../agent-session-journal/forks/journal-sql-fork-copy'

function throwForkCancelledRefusal(): never {
  const refusal = agentConversationCopyRefusal(
    'agent_session_operation_invalid',
    { reason: 'forkCancelled' },
    'Fork cancelled.'
  )
  refusal.refusal.createAttemptRefusedBeforeCommit = true
  throw refusal
}

function assertForkNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throwForkCancelledRefusal()
  }
}

function normalizeForkCopyFailure(
  error: unknown,
  name: string,
  sessionId: string,
  signal: AbortSignal | undefined,
  logger: StructuredAgentSessionForkInput['host']['deps']['logger'],
  fail: (message: string | AgentSessionRefusalError) => never
): never {
  if (signal?.aborted || isConversationCopyCancelledError(error)) {
    throwForkCancelledRefusal()
  }
  if (isAgentSessionRefusalError(error)) {
    return fail(error)
  }
  if (error instanceof AgentConversationNotCopiedError) {
    const refusal = agentConversationCopyRefusal(
      'agent_session_operation_invalid',
      { reason: error.reason },
      error.message
    )
    refusal.refusal.createAttemptRefusedBeforeCommit = true
    return fail(refusal)
  }
  logger.warn('native conversation copy failed', { scope: 'chat-fork', sessionId, error })
  const message =
    error instanceof AgentConversationCopyError || error instanceof AgentCliInstallationError
      ? error.message
      : error instanceof Error &&
          (error.name === 'TimeoutError' ||
            (error.cause instanceof Error && error.cause.name === 'TimeoutError'))
        ? `${name} took too long to copy this chat. Try again.`
        : `${name} could not copy this conversation. Try again.`
  // Copy failed before any Orca session committed; mark pre-commit so launch recovery never auto-restarts.
  const refusal = agentConversationCopyRefusal(
    'agent_session_operation_invalid',
    { reason: 'providerRejected' },
    message
  )
  refusal.refusal.createAttemptRefusedBeforeCommit = true
  return fail(refusal)
}

export async function prepareStructuredAgentSessionFork(
  input: StructuredAgentSessionForkInput
): Promise<AgentSessionAttachParams> {
  assertForkNotCancelled(input.signal)
  const { host } = input
  const name = acpAgentName(input.agent)
  const {
    record,
    proof,
    metadata,
    transcriptImport,
    selected,
    sourceHead,
    providerSessionId,
    requireCurrent,
    fail,
    throughItemId
  } = await admitStructuredAgentSessionFork(input)
  // The fork mark comes from the record's forkedFrom, so the name stays the source's own.
  const title = normalizeAgentSessionConversationName(
    agentSessionRecordShownName(host.deps.store, record) || defaultAgentChatLabel(input.agent)
  )!
  const inherited = {
    location: input.location,
    provider: input.agent,
    agent: input.agent,
    runtimeKind: 'native' as const,
    options: {
      ...record.options,
      ...(record.permissionMode
        ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: record.permissionMode }
        : {})
    },
    ...(record.launchArgs ? { launchArgs: record.launchArgs } : {})
  }
  const fork = (prepared: JournalSqlForkCopy) => ({
    sessionId: record.sessionId,
    itemId: throughItemId,
    revalidate: async () => {
      await requireCurrent()
    },
    prepared,
    withAdmission: <T>(run: () => Promise<T>) =>
      host.withForkSourceAdmission(record.sessionId, async () => {
        await requireCurrent()
        return run()
      })
  })
  // The first message starts a fresh session and hands it the copied history.
  if (proof.capability === 'portable') {
    assertForkNotCancelled(input.signal)
    const prepared = await host.deps.journalDatabase.prepareForkCopy({ source: proof })
    assertForkNotCancelled(input.signal)
    return {
      envelope: input.envelope,
      fork: { ...fork(prepared), conversationName: title },
      ...inherited,
      accountHome: record.accountHome
    }
  }
  if (!sourceHead || !metadata || !transcriptImport || !providerSessionId) {
    throw new Error('a native fork requires the source conversation')
  }
  // After a Codex account switch the founding home can hold an older copy of the thread.
  // The child must resume in the same home where the provider writes the fork.
  const launchedHome = record.launchedAccount?.accountHome
  const homeKey = (home: AgentSessionAccountHome) =>
    normalizeRuntimePathForLocalPlatform(agentSessionAccountHomePath(home) ?? '', process.platform)
  let accountHome =
    input.agent === 'codex' &&
    launchedHome &&
    agentPinsAccountHome(metadata.definition, launchedHome) &&
    homeKey(launchedHome) !== homeKey(record.accountHome)
      ? launchedHome
      : record.accountHome
  assertForkNotCancelled(input.signal)
  const copyFromHome = () =>
    host.deps.adapter.copyConversation!({
      record,
      checkpoint: selected.checkpoint,
      title,
      ...(input.signal ? { signal: input.signal } : {}),
      identity: {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: input.agent,
        providerHandle: sourceHead.handle
      },
      targetSessionId: input.envelope.sessionId,
      providerSessionId,
      accountHome
    })
  const copying = copyFromHome().catch((error: unknown) => {
    if (
      input.signal?.aborted ||
      isConversationCopyCancelledError(error) ||
      accountHome === record.accountHome ||
      !(error instanceof Error && error.cause instanceof AgentConversationCopySourceMissingError)
    ) {
      throw error
    }
    // Turning off shared history or removing an account can leave the reply only here.
    accountHome = record.accountHome
    return copyFromHome()
  })
  const copy = await copying.catch((error: unknown) =>
    normalizeForkCopyFailure(error, name, record.sessionId, input.signal, host.deps.logger, fail)
  )
  assertForkNotCancelled(input.signal)
  await requireCurrent()
  if (!copy.sessionId.trim() || copy.sessionId === providerSessionId) {
    fail(`${name} did not save an independent chat copy. Try again.`)
  }
  requireUnownedStructuredAgentSessionAdoption({
    host,
    agent: input.agent,
    providerSessionId: copy.sessionId,
    selfSessionId: input.envelope.sessionId
  })
  const providerHandle = {
    transport: metadata.definition.handleTransport,
    agent: input.agent,
    nativeId: transcriptImport.handleNamesTranscript ? copy.filePath! : copy.sessionId,
    ...(copy.resumeCursor ? { resumeCursor: copy.resumeCursor } : {})
  }
  const prepared = await host.deps.journalDatabase.prepareForkCopy({
    source: proof,
    ...(input.agent === 'codex'
      ? { sourceThreadId: providerSessionId, childThreadId: copy.sessionId }
      : {})
  })
  return {
    envelope: input.envelope,
    fork: {
      ...fork(prepared),
      ...(copy.sourceKeepsSchedules ? { sourceKeepsSchedules: true as const } : {}),
      ...(copy.coverage
        ? {
            historyOrigin: {
              version: 1 as const,
              kind: 'native_copy' as const,
              providerHandle: agentSessionJournalProviderHandle({
                agent: input.agent,
                providerHandle
              }),
              agent: input.agent,
              ...copy.coverage,
              ids: [...new Set(copy.coverage.ids)]
            }
          }
        : {})
    },
    ...inherited,
    accountHome,
    adopt: { providerHandle, conversationName: title }
  }
}
