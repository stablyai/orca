// agent.launch lets the host choose chat or PTY; worktree.create with startupAgent forces an agent-first terminal.
// Build from existing create params and strip reserved agent fields so the legacy fallback stays equivalent.

import {
  isAgentLaunchChatFallback,
  isAgentLaunchModeReceipt,
  withoutReservedAgentCreateFields,
  type AgentLaunchPlacement,
  type AgentLaunchPrompt,
  type AgentLaunchResult
} from '../../../../src/shared/agent-launch/contracts/agent-launch-intent'
import {
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { agentSessionRowId } from '../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RpcSendParams } from '../../../../src/shared/rpc-contract/rpc-send-params'
import { translate } from '../../i18n/mobile-i18n'
import type { WorkspaceCreateParams } from '../../new-workspace/creation/workspace-create-params'

// False identifies older hosts without agent.launch.
export type AgentLaunchSupport = {
  replay: boolean
  /** Its receipt reports setup the host skipped; without it a pinned setup must create through worktree.create. */
  reportsSetupTrustMismatch?: boolean
  /** Delivers draft prompts on terminal outcomes and keeps structured chats at rest; older hosts drop terminal drafts. */
  supportsDraftPrompt?: boolean
}

export function readAgentLaunchSupport(
  capabilities: readonly string[] | null | undefined
): AgentLaunchSupport | false {
  if (!capabilities?.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY)) {
    return false
  }
  return {
    replay: capabilities.includes(AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY),
    reportsSetupTrustMismatch: capabilities.includes(
      AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
    ),
    supportsDraftPrompt: capabilities.includes(AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY)
  }
}

export type WorktreeCreateAgentLaunch = {
  agent: TuiAgent
  supported: AgentLaunchSupport | false | Promise<AgentLaunchSupport | false>
  prompt?: AgentLaunchPrompt
  /** Model and effort the host applies on whichever route it picks. */
  sessionOptions?: Readonly<Record<string, string>>
  /** This phone's Chat or Terminal choice; the host still opens a chat only where one can run. */
  nativeChatDefault?: boolean
}

export type AgentLaunchCreateOutcome = {
  worktreeId: AgentLaunchResult['worktreeId']
  structuredTabId?: string
  warning?: string
  /** The agent started without the prompt it was given; the caller still owns the text. */
  promptNotSent?: true
  promptUnconfirmed?: true
}

export function agentLaunchCreateParams(
  agent: TuiAgent,
  create: WorkspaceCreateParams,
  operationId?: string | null,
  {
    prompt,
    sessionOptions,
    nativeChatDefault
  }: Pick<WorktreeCreateAgentLaunch, 'prompt' | 'sessionOptions' | 'nativeChatDefault'> = {}
): RpcSendParams<'agent.launch'> {
  return {
    agent,
    ...(operationId ? { operationId } : {}),
    ...(prompt ? { prompt } : {}),
    ...(sessionOptions ? { sessionOptions: { ...sessionOptions } } : {}),
    ...(nativeChatDefault !== undefined ? { nativeChatDefault } : {}),
    target: { kind: 'create-worktree', create: withoutReservedAgentCreateFields(create) }
  }
}

// Use the separate replay method: older hosts would strip operationId from agent.launch and run an unprotected duplicate.
export function agentLaunchExistingParams(args: {
  agent: TuiAgent
  worktreeId: string
  operationId: string
  prompt?: AgentLaunchPrompt
  agentArgs?: string
  surface?: 'chat' | 'terminal'
  nativeChatDefault?: boolean
  launchSource?: string
  paneKey?: string
  sessionId?: string
  placement?: AgentLaunchPlacement
  sessionOptions?: Readonly<Record<string, string>>
  chatOptions?: Readonly<Record<string, string>>
  cwd?: string
}): RpcSendParams<'agent.launchReplay'> {
  return {
    agent: args.agent,
    ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
    ...(args.surface ? { surface: args.surface } : {}),
    ...(args.nativeChatDefault !== undefined ? { nativeChatDefault: args.nativeChatDefault } : {}),
    operationId: args.operationId,
    target: { kind: 'existing', worktree: `id:${args.worktreeId}` },
    ...(args.prompt ? { prompt: args.prompt } : {}),
    ...(args.sessionOptions ? { sessionOptions: { ...args.sessionOptions } } : {}),
    ...(args.chatOptions ? { chatOptions: { ...args.chatOptions } } : {}),
    ...(args.launchSource ? { launchSource: args.launchSource } : {}),
    ...(args.paneKey ? { paneKey: args.paneKey } : {}),
    ...(args.sessionId ? { sessionId: args.sessionId } : {}),
    ...(args.placement ? { placement: args.placement } : {}),
    ...(args.cwd ? { cwd: args.cwd } : {})
  }
}

// The host publishes and activates its chosen surface before replying; navigate to the workspace without racing that snapshot.
export function readAgentLaunchCreateOutcome(
  result: unknown,
  submitted = false
): AgentLaunchCreateOutcome | null {
  if (!result || typeof result !== 'object' || !('worktreeId' in result)) {
    return null
  }
  const worktreeId = result.worktreeId
  if (typeof worktreeId !== 'string' || !worktreeId.trim()) {
    return null
  }
  const structuredTabId = readStructuredLaunchTabId(result)
  const delivery = submittedPromptOutcome(result)
  const unconfirmed = submitted && delivery === 'unconfirmed'
  const warning = [unconfirmed && promptUnconfirmedMessage(), readAgentLaunchNotice(result)]
    .filter(Boolean)
    .join(' ')
  return {
    worktreeId,
    ...(structuredTabId ? { structuredTabId } : {}),
    ...(warning ? { warning } : {}),
    ...(unconfirmed ? { promptUnconfirmed: true as const } : {}),
    ...(delivery === 'not-delivered' ? { promptNotSent: true as const } : {})
  }
}

export function promptUnconfirmedMessage(): string {
  return translate(
    'session.newTabAgentHostLaunch.promptUnconfirmed',
    "The agent started, but couldn't confirm the prompt was sent."
  )
}

function submittedPromptOutcome(result: object): 'sent' | 'not-delivered' | 'unconfirmed' {
  const prompt = 'prompt' in result ? result.prompt : undefined
  if (
    typeof prompt === 'object' &&
    prompt !== null &&
    'delivery' in prompt &&
    prompt.delivery === 'submit' &&
    'outcome' in prompt
  ) {
    if (
      prompt.outcome === 'handed-to-terminal' ||
      (prompt.outcome === 'journaled' &&
        'messageId' in prompt &&
        typeof prompt.messageId === 'string' &&
        prompt.messageId.trim())
    ) {
      return 'sent'
    }
    if (prompt.outcome === 'not-delivered') {
      return 'not-delivered'
    }
  }
  return 'unconfirmed'
}

function readStructuredLaunchTabId(source: unknown): string | undefined {
  if (!source || typeof source !== 'object' || !('outcome' in source)) {
    return undefined
  }
  const { outcome } = source
  if (
    !outcome ||
    typeof outcome !== 'object' ||
    !('kind' in outcome) ||
    outcome.kind !== 'structured'
  ) {
    return undefined
  }
  const tabId =
    'tabId' in outcome && typeof outcome.tabId === 'string' && outcome.tabId.trim()
      ? outcome.tabId
      : undefined
  // The reply names the desktop's tab; the phone's session tabs name a chat by its session.
  if ('sessionId' in outcome && typeof outcome.sessionId === 'string' && outcome.sessionId.trim()) {
    return agentSessionRowId(outcome.sessionId, tabId)
  }
  if (tabId) {
    return tabId
  }
  return 'handle' in outcome && typeof outcome.handle === 'string' && outcome.handle.trim()
    ? outcome.handle
    : undefined
}

/** The launch reply's warning plus, when a chat-capable agent fell back to a terminal, the host's reason. */
export function readAgentLaunchNotice(source: unknown): string {
  if (!source || typeof source !== 'object') {
    return ''
  }
  const warning =
    'warning' in source && typeof source.warning === 'string' ? source.warning.trim() : ''
  const receipt =
    'receipt' in source && isAgentLaunchModeReceipt(source.receipt) ? source.receipt : null
  const fallback = receipt && isAgentLaunchChatFallback(receipt) ? receipt.detail.trim() : ''
  return [warning, fallback].filter(Boolean).join(' ')
}

// Capability probing can beat this client’s advertisement; method refusal permits legacy create fallback.
export function isAgentLaunchUnsupportedRefusal(error: {
  code?: string
  message?: string
}): boolean {
  if (error.code === 'method_not_found' || error.code === 'forbidden') {
    return true
  }
  return (error.message ?? '').includes('agent_launch_unsupported')
}
