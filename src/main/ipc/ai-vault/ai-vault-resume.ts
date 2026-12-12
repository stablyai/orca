import { AiVaultPrepareSessionResumeParams } from '../../../shared/rpc-contract/ai-vault/ai-vault-params'
import {
  prepareStructuredChatCliFork,
  type StructuredChatCliForkOptions
} from '../../ai-vault/structured-sessions/structured-chat-cli-fork'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  AiVaultPrepareSessionResumeRequest,
  AiVaultPrepareSessionResumeResult,
  AiVaultSessionResumePreparation
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { assertLegacyAiVaultResumeAllowed } from '../../ai-vault/structured-sessions/structured-session-ownership'
import { tryEnsureStructuredAgentSessionHostForResume } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { copyStructuredChatConversation } from '../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import { wakeNativeChatTranscriptDistro } from '../../native-chat/transcript-discovery/native-chat-open-wake'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { prepareAiVaultSessionHandoff } from './ai-vault-handoff'
import type { AiVaultSessionHandoffArgs } from '../../../shared/ai-vault/contracts/ai-vault-session-handoff'

export type AiVaultResumeHandlerOptions = {
  getUserDataPath?: () => string
  ensureStructuredSessionOwnership?: () => Promise<void>
  prepareSessionResume?: AiVaultSessionResumePreparation
  resolveChatForkTerminalLaunchRuntime?: StructuredChatCliForkOptions['resolveTerminalLaunchRuntime']
  prepareRuntimeSessionResume?: (
    environmentId: string,
    args: AiVaultPrepareSessionResumeRequest
  ) => Promise<AiVaultPrepareSessionResumeResult>
}

export function registerAiVaultResumeHandler(
  options: AiVaultResumeHandlerOptions,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('aiVault:prepareSessionResume', (_event, args: AiVaultPrepareSessionResumeRequest) =>
    prepareAiVaultSessionResume(args, options)
  )
  ipc.handle('aiVault:prepareSessionHandoff', (_event, args: AiVaultSessionHandoffArgs) =>
    prepareAiVaultSessionHandoff(args, options.getUserDataPath)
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
    return options.prepareRuntimeSessionResume(executionHost.environmentId, args)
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
      options.prepareSessionResume ?? (async () => ({ useRealCodexHome: false })),
      options.getUserDataPath || options.resolveChatForkTerminalLaunchRuntime
        ? {
            dataDirectory: options.getUserDataPath?.(),
            resolveTerminalLaunchRuntime: options.resolveChatForkTerminalLaunchRuntime
          }
        : undefined
    )
  }
  // Why: the desktop process must never materialize transcript paths owned by an SSH host.
  if (executionHost?.kind === 'ssh') {
    return { useRealCodexHome: false }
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
  return (
    (await copyStructuredChatConversation(args)) ??
    options.prepareSessionResume?.(args) ?? { useRealCodexHome: false }
  )
}
