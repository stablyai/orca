import { aiVaultAgentLabel, type AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultChatFolderRequest,
  aiVaultSessionAfterResumePreparation,
  aiVaultSessionNeedsResumePreparation,
  aiVaultTerminalResumeRequest
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { aiVaultResumePreparationRun } from './mobile-ai-vault-resume-operations'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { translate } from '../i18n/mobile-i18n'

// Why: without an explicit timeout, a socket drop mid-resume parks the request
// on the reconnect waiter for the full reconnect budget, pinning the spinner.
export const RESUME_RPC_TIMEOUT_MS = 30_000

/** Every terminal resume asks the host first, as desktop does: it refuses a conversation a chat now holds. */
export async function prepareMobileAiVaultSessionResume(
  client: UnvalidatedRpcRequestPort,
  session: AiVaultSession
): Promise<AiVaultSession> {
  const response = await aiVaultResumePreparationRun.request(
    client,
    aiVaultTerminalResumeRequest({
      agent: session.agent,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      filePath: session.filePath,
      codexHome: session.codexHome,
      executionHostId: session.executionHostId
    }),
    { timeoutMs: RESUME_RPC_TIMEOUT_MS }
  )
  if (!response.ok) {
    throw new Error(
      response.error?.message ||
        translate(
          'session.aiVaultResumePreparation.prepareFailed',
          'Could not prepare this legacy Codex session. Retry resume.'
        )
    )
  }
  const result = aiVaultResumePreparationRun.interpret(response)
  // Why: old resumes kept the recorded home for sessions that need no readying.
  if (!aiVaultSessionNeedsResumePreparation(session)) {
    return aiVaultSessionAfterResumePreparation(session, {
      useRealCodexHome: false,
      installedAgentCommand: result?.installedAgentCommand
    })
  }
  return aiVaultSessionAfterResumePreparation(session, {
    useRealCodexHome: result?.useRealCodexHome === true,
    substituteCodexHome: result?.substituteCodexHome
  })
}

/** The row may be from before its workspace moved, so its host says where the folder is now. */
export async function mobileSessionInCurrentFolder(
  client: UnvalidatedRpcRequestPort,
  session: AiVaultSession
): Promise<AiVaultSession> {
  const request = aiVaultChatFolderRequest(session)
  if (!request) {
    return session
  }
  const response = await aiVaultResumePreparationRun.request(client, request, {
    timeoutMs: RESUME_RPC_TIMEOUT_MS
  })
  if (!response.ok && response.error?.code === 'invalid_argument') {
    return session // An older host doesn't know the question.
  }
  const answer = aiVaultResumePreparationRun.interpret(response)?.chatFolder
  return answer ? { ...session, movedTo: answer.movedTo } : session
}

/** Desktop's wording for the host's resume refusals, which arrive as bare codes from prepare, create or send. */
export function aiVaultResumeRefusalText(
  message: string,
  agent: AiVaultSession['agent']
): string | null {
  const options = { agent: aiVaultAgentLabel(agent) }
  switch (message) {
    case 'agent_session_conflict':
      return translate(
        'session.aiVaultResumePreparation.openInChat',
        'This {{agent}} conversation is open in a chat. Refresh Agent history to open it.',
        options
      )
    case 'agent_session_ownership_unknown':
      return translate(
        'session.aiVaultResumePreparation.ownershipUnknown',
        'Orca could not confirm who owns this {{agent}} conversation. Refresh Agent history and try again.',
        options
      )
    case 'execution_owner_reconciling':
      return translate(
        'session.aiVaultResumePreparation.preparationRefused',
        'Orca could not prepare this {{agent}} conversation. Start a new chat to continue.',
        options
      )
    default:
      return null
  }
}
