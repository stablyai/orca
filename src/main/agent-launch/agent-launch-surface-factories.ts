import type { RuntimeTerminalCreate } from '../../shared/terminal/runtime/runtime-terminal-create-contract'
/**
 * The factories `executeAgentLaunch` is handed: how a surface and a workspace are BUILT once the
 * executor has decided which. Separate from the executor because they are the contract each caller
 * implements, not part of the sequencing it runs.
 */

import type {
  AgentLaunchIntent,
  AgentLaunchPrompt,
  AgentLaunchMode
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import { AgentLaunchSurfaceUnavailableError } from './agent-launch-surface-refusal'
import type { StructuredAgentId } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAnyRefusalDetails } from '../../shared/agent-session/failures/agent-session-refusal-details'
import type { StructuredAgentSessionFirstMessage } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { SetupTrustMismatch } from '../../shared/worktree/create-types'
import type { AgentLaunchParams } from '../../shared/rpc-contract/agent-launch/agent-launch-params'
import { toAgentLaunchPreferences } from '../../shared/agent-launch/choices/agent-launch-preferences'
import {
  isStructuredOnlyWorkerLaunchPreferences,
  structuredOnlyModelLaunchRefusal
} from '../../shared/agent-launch/choices/agent-launch-model-preferences'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { assertOpenCodeModelLaunchPreferencesAbsent } from '../opencode/model-launch/opencode-model-startup-plan'

/** Inject creation so orchestration can add subscriptions without duplicating launch sequencing. */
export type AgentLaunchSurfaceFactory = {
  createStructuredSession(args: {
    worktreeId: string
    agent: StructuredAgentId
    chatOptions?: Readonly<Record<string, string>>
    options?: Readonly<Record<string, unknown>>
    /** Caller-minted ID; reject with AgentLaunchSessionAlreadyExistsError if taken. */
    sessionId?: string
    /** Caller-reserved tab ID; omit to use the ID clients derive. */
    tabId?: string
    /** Keep chat idle until the caller submits its first message. */
    withoutPrompt?: true
    firstMessage?: StructuredAgentSessionFirstMessage
    /** The provider conversation the chat continues. */
    resumeFrom?: { providerSessionId: string }
    signal?: AbortSignal
  }): Promise<AgentLaunchStructuredSurface>
  createTerminalAgent(args: {
    worktreeId: string
    agent: TuiAgent
    options?: Readonly<Record<string, unknown>>
    /** Offer on argv; promptRodeLaunchCommand confirms whether the typed line carried it. */
    startupPrompt?: string
    /** Unsent draft text pasted into the agent composer once ready. */
    startupDraft?: string
    /** Replaces the settings default for this launch only; `null` means no arguments at all. */
    agentArgs?: string | null
    cwd?: string
    launchSource?: string
    /** Caller-minted pane; reject with AgentLaunchPaneAlreadyLiveError if live. */
    paneKey?: string
    viewMode?: 'terminal' | 'chat'
    /** Account routing overrides merged over the agent environment. */
    accountEnv?: Readonly<Record<string, string>>
    /** The launch's caller gave up: the terminal does not spawn. */
    signal?: AbortSignal
  }): Promise<{
    handle: string
    /** Omit when the runtime reports no pane; never invent one. */
    paneKey?: string
    warning?: string
    terminalCreation?: RuntimeTerminalCreate
    promptRodeLaunchCommand?: boolean
  }>
  /** Paste into a live PTY; return false on failure without failing the running launch. */
  deliverTerminalPrompt?(args: {
    handle: string
    agent: TuiAgent
    /** False for a reused terminal; the surface still awaits the composer of a launch that is starting. */
    freshLaunch: boolean
    terminalCreation?: RuntimeTerminalCreate
    prompt: AgentLaunchPrompt
    /** Abort readiness waits and refuse pending pastes. */
    signal?: AbortSignal
  }): Promise<boolean>
}

/** The created chat and its committed opening submission. */
export type AgentLaunchStructuredSurface = {
  sessionId: string
  handle: string
  fence: number
  firstMessage?: { clientMessageId: string }
  /** Older hosts may omit the host-owned tab ID. */
  tabId?: string
}

/** Proves no session was committed, permitting terminal fallback. */
export class AgentLaunchStructuredSessionRefusedError extends Error {
  readonly code: string

  constructor(
    code: string,
    message: string,
    /** Refused before attach: the create started nothing. */
    readonly beforeCommit = false,
    /** The refusal's reason and facts, such as the chat that holds the conversation. */
    readonly details?: AgentSessionAnyRefusalDetails
  ) {
    super(message)
    this.name = 'AgentLaunchStructuredSessionRefusedError'
    this.code = code
  }
}

export type AgentLaunchWorkspaceFactory = {
  createWorktree(args: {
    create: Readonly<Record<string, unknown>>
    /** Register before announcing the workspace. */
    onWorkspaceCreated?: (worktreeId: string) => void
    promisedAgentChat?: boolean
    /** Terminal startup runs behind setup; structured launches must await setup explicitly. */
    startupAgent: TuiAgent | undefined
    /** The startup command builder measures whether this argv prompt fits. */
    startupPrompt?: string
    /** Unsent draft text prefilled or pasted into the startup terminal once ready. */
    startupDraft?: string
    /** Legacy delivery lets the create own all prompt lengths and agents. */
    legacyPrompt?: AgentLaunchPrompt
    agentArgs?: string | null
    cwd?: string
    launchSource?: string
    paneKey?: string
    options?: Readonly<Record<string, unknown>>
    /** Account routing overrides merged over the startup agent environment. */
    accountEnv?: Readonly<Record<string, string>>
  }): Promise<{
    worktreeId: string
    /** Host-resolved root, available only after creation. */
    workspacePath?: string
    /** Null means local; absent means unresolved. */
    connectionId?: string | null
    startupTerminalHandle: string | undefined
    startupTerminalCreation?: RuntimeTerminalCreate
    startupTerminalPaneKey?: string
    setupTrustMismatch?: SetupTrustMismatch
    warning?: string
    promptRodeLaunchCommand?: boolean
  }>
  /** Leave a usable workspace when chat creation has an indeterminate outcome. */
  createRecoveryShell?: (worktreeId: string) => Promise<void>
  createFolderWorkspace?: AgentLaunchWorkspaceFactory['createWorktree']
}

/** The options a terminal leg starts with: a caller's saved chat choice applies to it too. */
function terminalLaunchOptions(intent: Pick<AgentLaunchIntent, 'sessionOptions' | 'chatOptions'>) {
  return intent.sessionOptions ?? intent.chatOptions
}

function hasExplicitModelOrEffortOption(
  options: Readonly<Record<string, unknown>> | undefined
): boolean {
  return (
    (typeof options?.model === 'string' && options.model.trim().length > 0) ||
    (typeof options?.effort === 'string' && options.effort.trim().length > 0)
  )
}

/** A terminal would start a fresh conversation, not the one a resume names. */
function assertResumeOpensChat(
  intent: Pick<AgentLaunchIntent, 'agent' | 'resumeFrom'>,
  mode: AgentLaunchMode
): void {
  if (intent.resumeFrom && mode !== 'structured') {
    throw new AgentLaunchSurfaceUnavailableError(
      `${formatAgentTypeLabel(intent.agent)} can't resume a session as a chat here. Nothing was started.`
    )
  }
}

/** Refuses, before anything exists, a terminal launch whose model/effort cannot reach its CLI,
 *  read as that terminal will receive it, after the shared preflight determines the actual route. */
export function assertTerminalLaunchAdmissible(
  intent: AgentLaunchIntent | AgentLaunchParams,
  mode: AgentLaunchMode
): void {
  assertResumeOpensChat(intent, mode)
  if (
    mode === 'terminal' &&
    isStructuredOnlyWorkerLaunchPreferences(intent.agent) &&
    hasExplicitModelOrEffortOption(intent.sessionOptions)
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      structuredOnlyModelLaunchRefusal(intent.agent)
    )
  }
  if (intent.reuseTerminal || intent.target.kind === 'create-worktree') {
    const options = mode === 'terminal' ? terminalLaunchOptions(intent) : intent.sessionOptions
    const preferences = toAgentLaunchPreferences(options, intent.agent)
    assertOpenCodeModelLaunchPreferencesAbsent(intent.agent, preferences)
  }
}

/** What every route that builds a terminal agent passes on, so the startup terminal of a new
 *  workspace and the terminal of an existing one start the same agent. */
export function terminalLaunchInputs(intent: AgentLaunchIntent) {
  return {
    // Projected for this agent by each terminal builder, which keeps only what has a flag.
    options: terminalLaunchOptions(intent),
    // `null` is a value the caller meant, so this tests for absence rather than falsiness.
    ...(intent.agentArgs !== undefined ? { agentArgs: intent.agentArgs } : {}),
    ...(intent.cwd ? { cwd: intent.cwd } : {}),
    ...(intent.launchSource ? { launchSource: intent.launchSource } : {}),
    ...(intent.paneKey ? { paneKey: intent.paneKey } : {}),
    ...(intent.accountEnv ? { accountEnv: intent.accountEnv } : {})
  }
}
