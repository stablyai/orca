import { agentChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import { agentSessionRecordShownName } from '../../../runtime/agent-session/records/agent-session-record-shown-name'
import { isInheritedAgentSessionItem } from '../../../../shared/agent-session/lifecycle/records/agent-session-fork'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  isAgentSessionRefusalError,
  type AgentSessionRefusalError
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionForkSourceAdmissionRefusal } from '../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import {
  AGENT_SESSION_FAILURE_COPY,
  sayAgentSessionFailureEnglish
} from '../../../../shared/agent-session/failures/agent-session-failure-copy'
import {
  AgentConversationCopyError,
  AgentConversationCopyStartError,
  agentConversationCopyRefusal
} from '../../conversation-adoption/agent-conversation-copy-error'
import { acpAgentName } from '../../../acp/session/acp-structured-agent-definitions'
import { readAcpForkSupport } from '../../../acp/capabilities/acp-fork-support'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import { importedAgentSessionForkTipSettled } from './imported-agent-session-fork-tip'
import { structuredAgentSessionForkBoundary } from './structured-agent-session-fork-boundary'
import { nativeForkCopyReaches } from './structured-agent-session-native-fork-reach'

export type StructuredAgentSessionForkInput = {
  host: StructuredAgentSessionHost
  sessionId: string
  throughItemId: string
  continueFromWorkspaceId?: string
  agent: StructuredAgentId
  location: AgentSessionExecutionLocation
  envelope: AgentSessionAttachParams['envelope']
}

/** This catch ends before native copying begins; only authored admission failures prove no copy. */
export async function admitStructuredAgentSessionFork(input: StructuredAgentSessionForkInput) {
  try {
    return await resolveForkSource(input)
  } catch (error) {
    if (
      isAgentSessionRefusalError(error) &&
      error.cause instanceof AgentConversationCopyError &&
      isAgentSessionForkSourceAdmissionRefusal(error.refusal)
    ) {
      error.refusal.createAttemptRefusedBeforeCommit = true
    }
    throw error
  }
}

async function resolveForkSource(input: StructuredAgentSessionForkInput) {
  const { host } = input
  let original = false
  for (;;) {
    const name = acpAgentName(input.agent)
    if (host.deps.store.selectWritableRecord(input.sessionId).kind === 'missing') {
      throw agentConversationCopyRefusal(
        'agent_session_identity_required',
        { reason: 'recordMissing' },
        original
          ? AGENT_SESSION_FAILURE_COPY.forkOriginalMissing.replace('{{agent}}', name)
          : `${name} could not find the source chat. Open the chat again, then try again.`
      )
    }
    const record = host.deps.store.requireWritableRecord(input.sessionId)
    const metadata = structuredAgentRuntimeMetadata(input.agent)
    const declared = host.deps.agents.capabilities(input.agent)
    let capability = declared?.fork
    const { head, pendingClear } = activeProviderContext(record)
    const fail = (
      message: string | AgentSessionRefusalError,
      reason:
        | 'conversationCleared'
        | 'rewindUnconfirmed'
        | 'turnActive'
        | 'savedConversationMissing'
        | 'providerRejected'
        | 'launchFolderMissing' = 'savedConversationMissing'
    ): never => {
      const refusal =
        typeof message === 'string'
          ? agentConversationCopyRefusal('agent_session_operation_invalid', { reason }, message)
          : message
      const failureReason = refusal.refusal.details?.reason
      if (original && !(refusal.cause instanceof AgentConversationCopyStartError)) {
        const piece =
          failureReason === 'savedConversationMissing'
            ? 'forkOriginalMissing'
            : failureReason === 'turnActive'
              ? 'forkOriginalLatestOnly'
              : 'forkOriginalUnavailable'
        const title = agentSessionRecordShownName(host.deps.store, record)?.trim()
        refusal.refusal.message = sayAgentSessionFailureEnglish(title ? `${piece}Named` : piece, {
          agent: name,
          detail: title
        })
        refusal.cause = new AgentConversationCopyError(refusal.refusal.message)
      }
      throw refusal
    }
    if (
      !capability ||
      (capability !== 'portable' &&
        (!metadata?.transcriptImport || !host.deps.adapter.copyConversation))
    ) {
      throw agentConversationCopyRefusal(
        'structured_agent_session_unsupported',
        { reason: 'hostUnsupported' },
        `${name} cannot copy a chat. Update ${name}, then try again.`
      )
    }
    const continuing = input.continueFromWorkspaceId !== undefined
    if (
      record.provider !== input.agent ||
      !matchesForkLocation(input, record.location) ||
      input.sessionId === input.envelope.sessionId
    ) {
      fail(`${name} could not open the source chat in this workspace. Open it again and try again.`)
    }
    if (
      (record.conversationCommand?.command === 'clear' &&
        (record.conversationCommand.phase === 'prepared' ||
          record.conversationCommand.state === 'unknown')) ||
      record.rewind?.phase === 'prepared' ||
      record.rewind?.phase === 'provider-succeeded'
    ) {
      fail(
        `${name} has no confirmed saved context to copy. Finish the rewind or send a message, then try again.`,
        record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded'
          ? 'rewindUnconfirmed'
          : 'conversationCleared'
      )
    }
    // Portable history starts a fresh thread rooted at the chosen checkout.
    if (continuing) {
      capability = 'portable'
    }
    const needsLatest = () => capability === 'tip' || continuing
    const anchor = record.forkedFrom?.childBoundary
    const { snapshot, submissionsToken: dispatch } = await host.forkBoundary(
      record.sessionId,
      input.throughItemId,
      anchor?.kind === 'item' ? anchor.itemId : undefined,
      needsLatest()
    )
    const boundary = (mode: typeof capability) =>
      structuredAgentSessionForkBoundary(snapshot, record, input.throughItemId, mode) ??
      fail(
        `${name} could not find this response in the current chat. Open the chat again and try again.`
      )
    let selected = boundary(capability)
    if (continuing && !selected.latest) {
      fail('The chat has moved on. Continue from its latest completed response.', 'turnActive')
    }
    const inherited = isInheritedAgentSessionItem(snapshot.items, anchor, input.throughItemId)
    // Orca copies a reply the agent's own copy cannot reach (an inherited one goes to the original
    // unless this chat has no conversation yet) or past its available tip.
    if (
      (capability === 'checkpoint' &&
        (!head ||
          (!inherited &&
            !nativeForkCopyReaches(selected.checkpoint.selectedItemId, head.handle)))) ||
      (capability === 'tip' &&
        declared?.portableFork &&
        (!selected.latest ||
          !head ||
          pendingClear ||
          readAcpForkSupport(input.agent) === 'unsupported'))
    ) {
      capability = 'portable'
      selected = boundary(capability)
    }
    const portable = capability === 'portable'
    if (!portable && (!head || pendingClear)) {
      fail(
        `${name} has no confirmed saved context to copy. Finish the rewind or send a message, then try again.`,
        'conversationCleared'
      )
    }
    // A portable fork copies this chat's own rows, inherited ones included, so it never needs the original.
    if (!portable && record.forkedFrom && inherited) {
      const ancestor = host.deps.store.getRecord(record.forkedFrom.sessionId)
      const originalHead = ancestor && activeProviderContext(ancestor).head
      const key = parseAgentJournalItemKey(input.throughItemId)
      input = {
        ...input,
        sessionId: record.forkedFrom.sessionId,
        throughItemId:
          key?.provider === 'codex' && key.threadId === head?.handle.nativeId && originalHead
            ? agentJournalItemKey({
                provider: 'codex',
                threadId: originalHead.handle.nativeId,
                turnId: key.turnId,
                ordinal: key.ordinal
              })
            : input.throughItemId
      }
      original = true
      continue
    }
    const admissions = host.deps.store.admittedSendCount(record.sessionId)
    const cwd =
      agentSessionPinnedLaunchDirectory(record) ??
      (await host.deps.resolveWorkspacePath?.(record.location.workspaceId))
    if (!cwd) {
      fail(
        `${name} could not open the source workspace. Open it again and try again.`,
        'launchFolderMissing'
      )
    }
    const workspaceCwd =
      cwd ??
      fail(
        `${name} could not open the source workspace. Open it again and try again.`,
        'launchFolderMissing'
      )
    const providerSessionId = head && metadata?.sessionHistory.rowSessionId(head)
    if (
      capability === 'tip' &&
      providerSessionId &&
      selected.latest &&
      !selected.checkpoint.settled
    ) {
      const launchEnv = { ...process.env, ...(await host.deps.resolveLaunchEnv?.(input.agent)) }
      selected.checkpoint.settled = await importedAgentSessionForkTipSettled({
        record,
        providerSessionId,
        selectedItemId: selected.checkpoint.selectedItemId,
        workspaceCwd,
        launchEnv
      })
    }
    // A running turn's reply is left out of the copy; one with no turn record (imported) is final.
    if (portable && selected.checkpoint.turnId && !selected.checkpoint.settled) {
      fail(
        `${name} can only fork a finished response. Wait for it to finish, then try again.`,
        'turnActive'
      )
    }
    if (capability === 'tip' && (!selected.latest || !selected.checkpoint.settled)) {
      fail(
        `${name} can only fork its latest finished response. Wait for it to finish, then try again.`,
        'turnActive'
      )
    }
    const throughItemId = input.throughItemId
    const requireCurrent = async () => {
      const current = host.deps.store.requireWritableRecord(record.sessionId)
      const currentAnchor = current.forkedFrom?.childBoundary
      const currentRead = await host.forkBoundary(
        record.sessionId,
        throughItemId,
        currentAnchor?.kind === 'item' ? currentAnchor.itemId : undefined,
        needsLatest()
      )
      const currentSnapshot = currentRead.snapshot
      const context = activeProviderContext(current)
      const transitionPending =
        (!portable && context.pendingClear) ||
        current.rewind?.phase === 'prepared' ||
        current.rewind?.phase === 'provider-succeeded' ||
        (current.conversationCommand?.command === 'clear' &&
          (current.conversationCommand.phase === 'prepared' ||
            current.conversationCommand.state === 'unknown'))
      const currentBoundary = transitionPending
        ? null
        : structuredAgentSessionForkBoundary(currentSnapshot, current, throughItemId, capability)
      if (
        !agentSessionExecutionLocationsEqual(current.location, record.location) ||
        currentBoundary?.retained !== selected.retained ||
        (needsLatest() &&
          (host.deps.store.admittedSendCount(record.sessionId) !== admissions ||
            currentRead.submissionsToken !== dispatch ||
            !currentBoundary.latest))
      ) {
        fail(`${name} could not finish the copy because the source context changed. Try again.`)
      }
      return { snapshot: currentSnapshot, boundary: currentBoundary! }
    }
    await requireCurrent()
    return {
      record,
      proof: {
        sessionId: record.sessionId,
        throughItemId,
        capability,
        retained: selected.retained,
        location: record.location,
        requireLatest: continuing,
        submissionsToken: dispatch
      },
      metadata,
      transcriptImport: metadata?.transcriptImport,
      selected,
      sourceHead: head,
      providerSessionId,
      requireCurrent,
      fail,
      throughItemId
    }
  }
}

function matchesForkLocation(
  input: StructuredAgentSessionForkInput,
  location: AgentSessionExecutionLocation
) {
  return input.continueFromWorkspaceId !== undefined
    ? agentChatPermissionModes(input.agent)?.modes.includes('ask') === true &&
        location.workspaceId === input.continueFromWorkspaceId &&
        location.workspaceId !== input.location.workspaceId &&
        location.executionHostId === 'local' &&
        input.location.executionHostId === 'local' &&
        location.wslDistro === input.location.wslDistro
    : agentSessionExecutionLocationsEqual(location, input.location)
}
