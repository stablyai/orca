import { AiVaultPrepareSessionResumeParams } from '#shared/rpc-contract/ai-vault/ai-vault-params'
import { prepareStructuredChatCliFork } from '../../ai-vault/structured-sessions/structured-chat-cli-fork'
import { chatFolderNow } from '../../ai-vault/scope/moved-chat-folders'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  AiVaultPrepareSessionResumeRequest,
  AiVaultPrepareSessionResumeResult,
  AiVaultSessionResumePreparation
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { prepareAntigravitySlotTerminalResume } from '../../ai-vault/deletion/host-session-delete'
import { assertLegacyAiVaultResumeAllowed } from '../../ai-vault/structured-sessions/structured-session-ownership'
import { tryEnsureStructuredAgentSessionHostForResume } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { copyStructuredChatConversation } from '../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import { wakeNativeChatTranscriptDistro } from '../../native-chat/transcript-discovery/native-chat-open-wake'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { withInstalledOpenCode2Command } from '../../opencode2/installed-opencode2-command'
import { prepareAiVaultSessionHandoff } from './ai-vault-handoff'
import type { AiVaultSessionHandoffArgs } from '#shared/ai-vault/contracts/ai-vault-session-handoff'

export type AiVaultResumeHandlerOptions = {
  getUserDataPath?: () => string
  ensureStructuredSessionOwnership?: () => Promise<void>
  invalidateMultiHostListCache?: () => void
  prepareSessionResume?: AiVaultSessionResumePreparation
  prepareRuntimeSessionResume?: (
    environmentId: string,
    args: AiVaultPrepareSessionResumeRequest
  ) => Promise<AiVaultPrepareSessionResumeResult>
}

export function registerAiVaultResumeHandler(
  options: AiVaultResumeHandlerOptions,
  ipc: IpcHandleRegistrar,
  invalidateMultiHostListCache?: () => void
): void {
  const wired = {
    ...options,
    ...(invalidateMultiHostListCache ? { invalidateMultiHostListCache } : {})
  }
  ipc.handle('aiVault:prepareSessionResume', (_event, args: AiVaultPrepareSessionResumeRequest) =>
    prepareAiVaultSessionResume(args, wired)
  )
  ipc.handle('aiVault:prepareSessionHandoff', (_event, args: AiVaultSessionHandoffArgs) =>
    prepareAiVaultSessionHandoff(args, wired.getUserDataPath)
  )
}

export async function prepareAiVaultSessionResume(
  args: AiVaultPrepareSessionResumeRequest,
  options: AiVaultResumeHandlerOptions
): Promise<AiVaultPrepareSessionResumeResult> {
  const executionHost = parseExecutionHostId(args.executionHostId)
  if (executionHost?.kind === 'runtime') {
    if (!options.prepareRuntimeSessionResume || isUnresolvedOwnerHostId(executionHost.id)) {
      throw new Error('The session host is unavailable. Reconnect it and retry resume.')
    }
    const result = await options.prepareRuntimeSessionResume(executionHost.environmentId, args)
    if (
      !('sourceChat' in args) &&
      !('copyCommandOnly' in args) &&
      !('chatFolder' in args) &&
      args.agent === 'antigravity' &&
      !args.fork
    ) {
      options.invalidateMultiHostListCache?.()
    }
    return result
  }
  if ('sourceChat' in args) {
    const parsed = AiVaultPrepareSessionResumeParams.parse(args)
    if (!('sourceChat' in parsed)) {
      throw new Error('Invalid chat source.')
    }
    if (executionHost?.kind === 'ssh') {
      throw new Error('This chat cannot be copied on this host.')
    }
    await options.ensureStructuredSessionOwnership?.()
    return prepareStructuredChatCliFork(
      parsed,
      options.prepareSessionResume ?? (async () => ({ useRealCodexHome: false }))
    )
  }
  // Why: the desktop process must never materialize transcript paths owned by an SSH host.
  if (executionHost?.kind === 'ssh') {
    return { useRealCodexHome: false }
  }
  if ('chatFolder' in args) {
    return chatFolderNow(args)
  }
  if ('copyCommandOnly' in args) {
    return withInstalledOpenCode2Command(args, { useRealCodexHome: false })
  }
  // Resuming a session is a user act: start its stopped distro before the gated transcript reads.
  await wakeNativeChatTranscriptDistro(wslDistroForPath(args.filePath))
  if (!isWslUncPath(args.filePath)) {
    if (options.ensureStructuredSessionOwnership) {
      await (args.codexHome === null && !args.fork
        ? tryEnsureStructuredAgentSessionHostForResume(options.ensureStructuredSessionOwnership)
        : options.ensureStructuredSessionOwnership())
    }
    assertLegacyAiVaultResumeAllowed(args)
  }
  if (
    args.agent === 'mistral-vibe' &&
    args.vibeCopyCwd !== undefined &&
    !args.fork &&
    !isWslUncPath(args.filePath)
  ) {
    const { prepareVibeCopyAccount } =
      await import('../../native-chat/transcript-history/mistral-vibe/vibe-history-stores')
    return prepareVibeCopyAccount(args.filePath, args.vibeCopyCwd, args.sessionId)
  }
  const copied = await copyStructuredChatConversation(args)
  if (copied) {
    return copied
  }
  await prepareAntigravitySlotTerminalResume(args, options.getUserDataPath?.())
  return withInstalledOpenCode2Command(
    args,
    (await options.prepareSessionResume?.(args)) ?? { useRealCodexHome: false }
  )
}
