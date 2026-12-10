import {
  admitStructuredAgentSessionFork,
  type StructuredAgentSessionForkInput
} from './structured-agent-session-fork-source'
import { agentSessionJournalProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { normalizeAgentSessionConversationName } from '../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { agentSessionRecordShownName } from '../../../runtime/agent-session/records/agent-session-record-shown-name'
import { AgentConversationCopyError } from '../../conversation-adoption/agent-conversation-copy-error'
import { AgentCliInstallationError } from '../../agent-launch/agent-cli-installation-error'
import { readAcpForkSupport } from '../../../acp/capabilities/acp-fork-support'
import { acpAgentName } from '../../../acp/session/acp-structured-agent-definitions'
import { AcpRpcError } from '../../../acp/transport/acp-errors'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { requireUnownedStructuredAgentSessionAdoption } from '../../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import type { JournalSqlForkCopy } from '../../agent-session-journal/journal-sql-fork-copy'

export async function prepareStructuredAgentSessionFork(
  input: StructuredAgentSessionForkInput
): Promise<AgentSessionAttachParams> {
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
    accountHome: record.accountHome,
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
    const prepared = await host.deps.journalDatabase.prepareForkCopy({ source: proof })
    return {
      envelope: input.envelope,
      fork: { ...fork(prepared), conversationName: title },
      ...inherited
    }
  }
  if (!sourceHead || !metadata || !transcriptImport || !providerSessionId) {
    throw new Error('a native fork requires the source conversation')
  }
  const supportBeforeCopy = readAcpForkSupport(input.agent)
  let copy: Awaited<ReturnType<NonNullable<typeof host.deps.adapter.copyConversation>>>
  try {
    copy = await host.deps.adapter.copyConversation!({
      record,
      checkpoint: selected.checkpoint,
      title,
      identity: {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: input.agent,
        providerHandle: sourceHead.handle
      },
      targetSessionId: input.envelope.sessionId,
      providerSessionId,
      accountHome: record.accountHome
    })
  } catch (error: unknown) {
    // Require the preserved -32601 cause so a copy child whose stop failed (`close()` -> false)
    // never proceeds to portable fallback while still holding its spawn window.
    const unsupportedFork =
      error instanceof Error && error.cause instanceof AcpRpcError && error.cause.code === -32601
    if (
      !input.forcePortable &&
      supportBeforeCopy === 'unknown' &&
      host.deps.agents.capabilities(input.agent)?.portableFork &&
      unsupportedFork
    ) {
      return prepareStructuredAgentSessionFork({ ...input, forcePortable: true })
    }
    if (isAgentSessionRefusalError(error)) {
      return fail(error)
    }
    host.deps.logger.warn('native conversation copy failed', {
      scope: 'chat-fork',
      sessionId: record.sessionId,
      error
    })
    return fail(
      error instanceof AgentConversationCopyError || error instanceof AgentCliInstallationError
        ? error.message
        : error instanceof Error &&
            (error.name === 'TimeoutError' ||
              (error.cause instanceof Error && error.cause.name === 'TimeoutError'))
          ? `${name} took too long to copy this chat. Try again.`
          : `${name} could not copy this conversation. Try again.`,
      'providerRejected'
    )
  }
  let providerHandle: {
    transport: string
    agent: typeof input.agent
    nativeId: string
    resumeCursor?: string
  }
  let prepared: JournalSqlForkCopy
  try {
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
    providerHandle = {
      transport: metadata.definition.handleTransport,
      agent: input.agent,
      nativeId: transcriptImport.handleNamesTranscript ? copy.filePath! : copy.sessionId,
      ...(copy.resumeCursor ? { resumeCursor: copy.resumeCursor } : {})
    }
    prepared = await host.deps.journalDatabase.prepareForkCopy({
      source: proof,
      ...(input.agent === 'codex'
        ? { sourceThreadId: providerSessionId, childThreadId: copy.sessionId }
        : {})
    })
  } catch (error) {
    await copy.discard?.().catch(() => undefined)
    throw error
  }
  let discarded = false
  const discardCopy = copy.discard
  const discardUncommitted = discardCopy
    ? async () => {
        const committed = host.deps.store.getRecord(input.envelope.sessionId)
        const committedThisCopy = committed?.providerHandleChain.some(
          (entry) => entry.handle.nativeId === providerHandle.nativeId
        )
        if (!discarded && !committedThisCopy) {
          discarded = true
          await discardCopy().catch(() => undefined)
        }
      }
    : undefined
  return {
    envelope: input.envelope,
    fork: {
      ...fork(prepared),
      ...(discardUncommitted ? { discardUncommitted } : {}),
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
    adopt: { providerHandle, conversationName: title }
  }
}
