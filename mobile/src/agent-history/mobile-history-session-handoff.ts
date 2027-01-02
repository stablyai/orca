import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionHandoffPrompts } from '#shared/ai-vault/contracts/ai-vault-session-handoff'
import { AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS } from '#shared/ai-vault/contracts/ai-vault-session-handoff'
import { mobileSessionInCurrentFolder } from './ai-vault-resume-preparation'
import { aiVaultHandOffFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'
import type { AgentSessionContinuationContextMode } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { translate } from '../i18n/mobile-i18n'
import { aiVaultSessionHandoffPromptRead } from './mobile-agent-history-operations'
import {
  launchAgentInExistingWorkspace,
  supportsMobileExistingAgentLaunch
} from '../session/agent-launch/mobile-existing-agent-launch'
import { AI_VAULT_SESSION_HANDOFF_RUNTIME_CAPABILITY } from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { MobileNewTabAgentOption } from '../session/agent-launch/mobile-new-tab-agent-options'
import {
  promptedAgentLaunchResult,
  type MobilePromptedAgentLaunch
} from '../session/agent-launch/mobile-prompted-agent-launch'

/** The host builds the prompt and starts the agent durably; older hosts get an update message. */
export function supportsMobileHistoryHandoff(capabilities: readonly string[] | undefined): boolean {
  return (
    capabilities?.includes(AI_VAULT_SESSION_HANDOFF_RUNTIME_CAPABILITY) === true &&
    supportsMobileExistingAgentLaunch(capabilities)
  )
}

export type MobileHistoryHandoff = {
  prompts: AiVaultSessionHandoffPrompts
  worktreeId: string
  /** Desktop's rule: the session's own directory, even when its workspace is gone; never one it moved out of. */
  cwd: string | null
}

/** The host builds desktop's prompt from the row the phone shows, saving a database row first. */
export async function prepareMobileHistoryHandoff(args: {
  client: RpcClient
  session: AiVaultSession
  worktreeId: string
}): Promise<MobileHistoryHandoff | null> {
  const session = await mobileSessionInCurrentFolder(args.client, args.session)
  const folder = aiVaultHandOffFolder(session)
  const reply = await aiVaultSessionHandoffPromptRead.request(
    args.client,
    {
      agent: session.agent,
      filePath: session.filePath,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      title: session.title,
      cwd: folder.named,
      lastUserPrompt: session.lastUserPrompt ?? null,
      previewMessages: session.previewMessages.map(({ role, text }) => ({ role, text }))
    },
    // The host may read a database row first, bounded by this same budget.
    { timeoutMs: AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS + 5_000 }
  )
  const prompts = interpretOrThrowRefusalMessage(
    () => aiVaultSessionHandoffPromptRead.interpret(reply),
    translate('agentHistory.handoff.launchFailed', 'Could not start a new thread.')
  )
  return prompts.focused ? { prompts, worktreeId: args.worktreeId, cwd: folder.start } : null
}

/** Starts the picked agent in the target workspace through the host's durable launch. */
export async function launchMobileHistoryHandoff(args: {
  client: RpcClient
  hostCapabilities: readonly string[] | undefined
  handoff: MobileHistoryHandoff
  mode: AgentSessionContinuationContextMode
  option: MobileNewTabAgentOption
}): Promise<MobilePromptedAgentLaunch> {
  if (!isTuiAgent(args.option.agent)) {
    return {
      kind: 'not-started',
      message: translate('agentHistory.handoff.launchFailed', 'Could not start a new thread.')
    }
  }
  const { prompts, worktreeId, cwd } = args.handoff
  const text = (args.mode === 'full' ? prompts.full : undefined) ?? prompts.focused ?? ''
  const launched = await launchAgentInExistingWorkspace({
    client: args.client,
    hostCapabilities: args.hostCapabilities,
    worktreeId,
    agent: args.option.agent,
    surface: args.option.chatOnly ? 'chat' : undefined,
    nativeChatDefault: args.option.nativeChatDefault,
    prompt: { text, delivery: 'submit' },
    ...(cwd ? { cwd } : {}),
    launchSource: 'mobile'
  })
  return promptedAgentLaunchResult(launched, text)
}
