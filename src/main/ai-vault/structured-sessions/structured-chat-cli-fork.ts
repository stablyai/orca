import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { codexHomeRolloutRelativePath } from '../../codex/history/resume/codex-rollout-layout'
import {
  agentForksConversations,
  agentForksThroughChat
} from '../../../shared/agent-launch/startup/agent-resume-argv'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type {
  AiVaultPrepareChatForkArgs,
  AiVaultPrepareSessionResumeResult,
  AiVaultSessionResumePreparation
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { readPiSessionHeader } from '../../pi/rpc/launch/rpc-launch-resolution'
import { copyStructuredChatRecordConversation } from './structured-chat-conversation-copy'
import { isAiVaultAgent } from '../listing/session-list-result-validation'
import type { JournalSavedContent } from '../../native-chat/agent-session-journal/forks/journal-domain-fork-reads'

function assertNativeConversationContent(content: JournalSavedContent): void {
  if (content !== 'content') {
    throw new HostCopyError(
      content === 'uncertain' ? 'chatCopySaveUnconfirmed' : 'chatCopyNoConversation'
    )
  }
}

/** A slow preparation must not launch from a chat that left this workspace. */
export function isStructuredChatCliForkSourceCurrent(
  sessionId: string,
  workspaceId: string
): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
  return Boolean(
    record &&
    record.location.workspaceId === workspaceId &&
    record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    record.location.wslDistro === null
  )
}

export async function prepareStructuredChatCliFork(
  args: AiVaultPrepareChatForkArgs,
  prepare: AiVaultSessionResumePreparation
): Promise<AiVaultPrepareSessionResumeResult> {
  const host = getStructuredAgentSessionHost()
  const record =
    host && host.deps.store.selectWritableRecord(args.sourceChat.sessionId).kind !== 'missing'
      ? host.deps.store.requireWritableRecord(args.sourceChat.sessionId)
      : undefined
  const metadata = record && structuredAgentRuntimeMetadata(record.provider)
  const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)
  if (
    !host ||
    !record ||
    !metadata ||
    !head ||
    record.location.workspaceId !== args.sourceChat.workspaceId ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null ||
    // A typed locator has no CODEX_HOME path; forking would silently use the default account.
    (record.provider === 'codex' && !isLegacyAgentSessionAccountHome(record.accountHome)) ||
    !isAiVaultAgent(record.provider) ||
    !agentForksConversations(record.provider)
  ) {
    throw new HostCopyError('chatCopyNotOnHost')
  }
  // A terminal resume can't cut where the rewind did, so it would bring back the undone turns.
  if (
    pendingAgentSessionRewindFork(record.rewind, head.handle.nativeId)?.replacesSessionId ===
    head.handle.nativeId
  ) {
    throw new HostCopyError('chatCopyAfterRewind')
  }
  const requireCurrent = (): void => {
    const current = host.deps.store.requireWritableRecord(record.sessionId)
    const currentHead = agentSessionProviderHandleChainHead(current.providerHandleChain)
    if (
      current.location.workspaceId !== record.location.workspaceId ||
      current.location.executionHostId !== record.location.executionHostId ||
      current.location.wslDistro !== record.location.wslDistro ||
      current.agentCopy !== record.agentCopy ||
      currentHead?.linkId !== head.linkId
    ) {
      throw new HostCopyError('chatCopyNotOnHost')
    }
  }
  const agent = record.provider
  const agentCopy = agentCopyForAgent(record.agentCopy, agent)
  // The terminal resumes where the chat runs, as its launch does: the pinned folder first.
  const cwd =
    agentSessionPinnedLaunchDirectory(record) ??
    (await host.deps.resolveWorkspacePath?.(record.location.workspaceId))
  if (!cwd || !isAbsolute(cwd) || isWslUncPath(cwd)) {
    throw new Error('The chat workspace is unavailable on this host.')
  }
  const providerSessionId = metadata.sessionHistory.rowSessionId(head)
  if (!providerSessionId.trim()) {
    throw new HostCopyError('chatCopyNoConversation')
  }
  assertNativeConversationContent(await host.savedContent(record.sessionId))
  if (agentForksThroughChat(agent)) {
    requireCurrent()
    const result = await copyStructuredChatRecordConversation(record, providerSessionId)
    const copy = result.forkedSession
    if (!copy || (agent === 'omp' && !copy.filePath)) {
      throw new Error('The agent did not return a saved conversation copy.')
    }
    return {
      ...result,
      cliForkSource: {
        ...(agentCopy ? { agentCopy } : {}),
        agent: copy.agent,
        // Older clients add this agent's launch flags to the copy's; its own CLI adds none.
        sourceAgent: copy.agent,
        sessionId: copy.sessionId,
        filePath: copy.filePath ?? '',
        codexHome: null,
        cwd,
        executionHostPlatform: process.platform
      }
    }
  }
  const importer = metadata.transcriptImport
  if (!importer) {
    throw new Error('This chat cannot be opened in the CLI.')
  }
  const launchEnv = process.env
  let filePath: string | null
  if (importer.handleNamesTranscript) {
    filePath = head.handle.nativeId
    if (head.handle.transport !== 'jsonl-rpc' || !isAbsolute(filePath) || isWslUncPath(filePath)) {
      throw new Error('The chat has no valid saved session file.')
    }
    const header = await readPiSessionHeader(filePath)
    if (!header || header.id !== providerSessionId) {
      throw new Error('The saved conversation does not match this chat.')
    }
  } else {
    const accountHome = chatForkHome(record, agentCopy, host.deps.resolveClaudeCopyHome)
    const store = importer.conversationStore({ accountHome, launchEnv })
    filePath = store
      ? await importer.findTranscript({ providerSessionId, store, launchEnv, workspaceCwd: cwd })
      : null
  }
  if (!filePath || !isAbsolute(filePath) || isWslUncPath(filePath)) {
    throw new HostCopyError('chatCopyNoConversation')
  }
  const saved = await stat(filePath)
  if (!saved.isFile() || saved.size === 0) {
    throw new HostCopyError('chatCopyNoConversation')
  }
  const codexHome =
    agent === 'codex' && isLegacyAgentSessionAccountHome(record.accountHome)
      ? record.accountHome.path
      : null
  requireCurrent()
  const result = await prepare({
    agent,
    sessionId: providerSessionId,
    filePath,
    codexHome,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    fork: true
  })
  const preparedHome = result.useRealCodexHome ? null : (result.substituteCodexHome ?? codexHome)
  if (codexHome && (result.useRealCodexHome || result.substituteCodexHome)) {
    // Codex canonicalizes CODEX_HOME, so Windows transcripts can carry a \\?\ prefix (#27200).
    const relativePath = codexHomeRolloutRelativePath(codexHome, filePath)
    if (!relativePath) {
      throw new Error('The prepared conversation is unavailable in the selected account.')
    }
    filePath = join(preparedHome ?? getSystemCodexHomePath(), relativePath)
    const preparedFile = await stat(filePath)
    if (!preparedFile.isFile() || preparedFile.size === 0) {
      throw new Error('The prepared conversation is unavailable in the selected account.')
    }
  }
  return {
    ...result,
    cliForkSource: {
      ...(agentCopy ? { agentCopy } : {}),
      agent,
      sourceAgent: agent,
      sessionId: providerSessionId,
      filePath,
      cwd,
      codexHome: preparedHome,
      executionHostPlatform: process.platform
    }
  }
}

function chatForkHome(
  record: AgentSessionRecord,
  agentCopy: string | undefined,
  resolveCopyHome?: (id: string) => string | undefined
) {
  if (record.provider !== 'claude' || (!agentCopy && !record.launchedAccount?.copyHome)) {
    return record.accountHome
  }
  // Only a chat launch moves its history between folders. The terminal would resume the old file.
  const home = record.launchedAccount?.accountHome ?? record.accountHome
  const nextHome = agentCopy && resolveCopyHome?.(agentCopy)
  if (
    nextHome
      ? !isLegacyAgentSessionAccountHome(home) || nextHome !== home.path
      : record.launchedAccount?.copyHome
  ) {
    throw new Error(
      'Send a message in the chat after changing the Claude folder, then open a copy in terminal.'
    )
  }
  return home
}
