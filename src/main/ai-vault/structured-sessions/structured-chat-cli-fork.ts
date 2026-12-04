import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { codexDatedRolloutRelativePath } from '../../codex/history/resume/codex-session-resume-home'
import {
  agentForksByTranscriptReference,
  agentForksConversations,
  agentForksThroughChat
} from '../../../shared/agent-launch/startup/agent-resume-argv'
import type { AgentLaunchRuntime } from '../../../shared/agent-launch/startup/agent-launch-runtime'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultPrepareChatForkArgs,
  AiVaultPrepareSessionResumeResult,
  AiVaultSessionResumePreparation
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isWslUncPath, parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { readPiSessionHeader } from '../../pi/rpc/launch/rpc-launch-resolution'
import { resolveAntigravityChatConversationStores } from '../../antigravity/antigravity-transcript-import'
import { copyStructuredChatRecordConversation } from './structured-chat-conversation-copy'
import { isAiVaultAgent } from '../listing/session-list-result-validation'
import type { JournalSavedContent } from '../../native-chat/agent-session-journal/journal-domain-fork-reads'

function assertNativeConversationContent(content: JournalSavedContent): void {
  if (content !== 'content') {
    throw new Error(
      content === 'uncertain'
        ? 'Could not confirm this conversation was saved. Try again after the agent responds.'
        : 'This chat has no saved conversation to copy.'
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

export type StructuredChatCliForkLaunchRuntime = Pick<AgentLaunchRuntime, 'platform' | 'pty'> & {
  workspacePath?: string | null
}

export type StructuredChatCliForkOptions = {
  resolveTerminalLaunchRuntime?: (args: {
    workspaceId: string
    agent: AiVaultAgent
    cwd: string
  }) =>
    | StructuredChatCliForkLaunchRuntime
    | undefined
    | Promise<StructuredChatCliForkLaunchRuntime | undefined>
}

export function assertStructuredChatCliForkRuntimeCompatible(
  runtime: StructuredChatCliForkLaunchRuntime | undefined,
  hostPlatform: NodeJS.Platform = process.platform
): void {
  if (!runtime) {
    return
  }
  if (
    runtime.platform !== hostPlatform ||
    isWslShellName(runtime.pty.shellOverride) ||
    Boolean(runtime.workspacePath && parseWslUncPath(runtime.workspacePath))
  ) {
    throw new Error('This session cannot be opened in the CLI.')
  }
}

export async function prepareStructuredChatCliFork(
  args: AiVaultPrepareChatForkArgs,
  prepare: AiVaultSessionResumePreparation,
  options?: StructuredChatCliForkOptions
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
    throw new Error('This chat has no saved conversation available on this host.')
  }
  // A terminal resume can't cut where the rewind did, so it would bring back the undone turns.
  if (
    pendingAgentSessionRewindFork(record.rewind, head.handle.nativeId)?.replacesSessionId ===
    head.handle.nativeId
  ) {
    throw new Error('Send a message after rewinding this chat, then open it in a terminal.')
  }
  const requireCurrent = (): void => {
    const current = host.deps.store.requireWritableRecord(record.sessionId)
    const currentHead = agentSessionProviderHandleChainHead(current.providerHandleChain)
    if (
      current.location.workspaceId !== record.location.workspaceId ||
      current.location.executionHostId !== record.location.executionHostId ||
      current.location.wslDistro !== record.location.wslDistro ||
      currentHead?.linkId !== head.linkId
    ) {
      throw new Error('This chat has no saved conversation available on this host.')
    }
  }
  const agent = record.provider
  // The terminal resumes where the chat runs, as its launch does: the pinned folder first.
  const cwd =
    agentSessionPinnedLaunchDirectory(record) ??
    (await host.deps.resolveWorkspacePath?.(record.location.workspaceId))
  if (!cwd || !isAbsolute(cwd) || isWslUncPath(cwd)) {
    throw new Error('The chat workspace is unavailable on this host.')
  }
  if (agentForksByTranscriptReference(agent) && options?.resolveTerminalLaunchRuntime) {
    assertStructuredChatCliForkRuntimeCompatible(
      await options.resolveTerminalLaunchRuntime({
        workspaceId: record.location.workspaceId,
        agent,
        cwd
      })
    )
  }
  const providerSessionId = metadata.sessionHistory.rowSessionId(head)
  if (!providerSessionId.trim()) {
    throw new Error('This chat has no saved conversation to copy.')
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
  const launchEnv = { ...process.env, ...(await host.deps.resolveLaunchEnv?.(agent)) }
  let filePath: string | null = null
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
    const stores =
      agent === 'antigravity'
        ? resolveAntigravityChatConversationStores(
            record.launchedAccount?.accountHome ?? record.accountHome,
            launchEnv
          )
        : [importer.conversationStore({ accountHome: record.accountHome, launchEnv })].filter(
            (entry): entry is string => Boolean(entry)
          )
    for (const store of stores) {
      filePath = await importer.findTranscript({
        providerSessionId,
        store,
        launchEnv,
        workspaceCwd: cwd
      })
      if (filePath) {
        break
      }
    }
  }
  if (!filePath || !isAbsolute(filePath) || isWslUncPath(filePath)) {
    throw new Error('This chat has no saved conversation to copy.')
  }
  const saved = await stat(filePath)
  if (!saved.isFile() || saved.size === 0) {
    throw new Error('This chat has no saved conversation to copy.')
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
    const relativePath = codexDatedRolloutRelativePath(join(codexHome, 'sessions'), filePath)
    if (!relativePath) {
      throw new Error('The prepared conversation is unavailable in the selected account.')
    }
    filePath = join(preparedHome ?? getSystemCodexHomePath(), 'sessions', relativePath)
    const preparedFile = await stat(filePath)
    if (!preparedFile.isFile() || preparedFile.size === 0) {
      throw new Error('The prepared conversation is unavailable in the selected account.')
    }
  }
  return {
    ...result,
    cliForkSource: {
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
