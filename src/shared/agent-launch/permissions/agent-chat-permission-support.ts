import { isAgentFullAccessBlocked } from './agent-full-access-policy'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from './agent-chat-permission-mode'
/** The modes one agent's chats offer. */
export type AgentChatPermissionModeSupport = {
  modes: readonly AgentChatPermissionMode[]
}

const CLAUDE_CHAT_PERMISSION_MODES: AgentChatPermissionModeSupport = {
  modes: ['ask', 'accept-edits', 'auto', 'full-access']
}

const CODEX_CHAT_PERMISSION_MODES: AgentChatPermissionModeSupport = {
  modes: ['ask', 'auto', 'full-access']
}

// ACP chats: Orca answers the agent's permission requests yes under Full access, else the person does.
const ACP_CHAT_PERMISSION_MODES: AgentChatPermissionModeSupport = {
  modes: ['ask', 'full-access']
}

// The agent's own Ask When Needed mode approves routine work and still asks before risky commands.
const ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES: AgentChatPermissionModeSupport = {
  modes: ['ask', 'auto', 'full-access']
}

// No Auto: the agent has no reviewer that answers approvals for the person.
const EDIT_ACCEPTING_CHAT_PERMISSION_MODES: AgentChatPermissionModeSupport = {
  modes: ['ask', 'accept-edits', 'full-access']
}

/** Every agent that has a native chat. */
export const NATIVE_CHAT_AGENTS = [
  'claude',
  'codex',
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'copilot',
  'cursor',
  'kimi',
  'kiro',
  'pi',
  'antigravity',
  'hermes',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'minimax-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'muse',
  'dsh',
  'qoder-cn',
  'mistral-vibe',
  'zcode'
] as const

export type NativeChatAgent = (typeof NATIVE_CHAT_AGENTS)[number]

const AGENT_CHAT_PERMISSION_MODES_BY_AGENT: Record<
  NativeChatAgent,
  AgentChatPermissionModeSupport | null
> = {
  claude: CLAUDE_CHAT_PERMISSION_MODES,
  codex: CODEX_CHAT_PERMISSION_MODES,
  grok: ACP_CHAT_PERMISSION_MODES,
  opencode: ACP_CHAT_PERMISSION_MODES,
  opencode2: ACP_CHAT_PERMISSION_MODES,
  omp: ACP_CHAT_PERMISSION_MODES,
  // Copilot ACP exposes native Manual (`off`), Assisted (`auto`), and Allow All (`on`) permissions.
  copilot: ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  cursor: ACP_CHAT_PERMISSION_MODES,
  kimi: ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  kiro: ACP_CHAT_PERMISSION_MODES,
  goose: ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  droid: ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  // Pi asks no approvals, so its chats run with every tool it has, as its terminal does.
  pi: null,
  // AGY offers native Accept edits and Auto modes; full access is a launch flag.
  antigravity: CLAUDE_CHAT_PERMISSION_MODES,
  hermes: EDIT_ACCEPTING_CHAT_PERMISSION_MODES,
  // Auggie asks none unless its own tool permissions say so, as in its terminal.
  aug: null,
  kilo: ACP_CHAT_PERMISSION_MODES,
  'mimo-code': ACP_CHAT_PERMISSION_MODES,
  'minimax-code': ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  gemini: ACP_CHAT_PERMISSION_MODES,
  // Qwen's own modes: Auto Edit approves edits, and Auto has a model approve what is safe.
  'qwen-code': CLAUDE_CHAT_PERMISSION_MODES,
  cline: ACP_CHAT_PERMISSION_MODES,
  // Devin's own modes: Code approves edits, and Smart has a model approve what is safe.
  devin: CLAUDE_CHAT_PERMISSION_MODES,
  // CodeBuddy's own modes, as Claude Code's: Accept Edits, and Auto has a model review each action.
  codebuddy: CLAUDE_CHAT_PERMISSION_MODES,
  // Muse MSP supports Ask (onRequest, judge off), Auto (promptUnmatched, judge on), and Full access (allowAll).
  muse: ASK_WHEN_NEEDED_CHAT_PERMISSION_MODES,
  dsh: ACP_CHAT_PERMISSION_MODES,
  'qoder-cn': ACP_CHAT_PERMISSION_MODES,
  'mistral-vibe': CLAUDE_CHAT_PERMISSION_MODES,
  // ZCode native modes: build (ask), edit (accept-edits), yolo (full-access); auto is reserved/unimplemented.
  zcode: EDIT_ACCEPTING_CHAT_PERMISSION_MODES
}

// Built once so a caller comparing supports by identity sees one per agent, as with the full table.
const WITHOUT_FULL_ACCESS: ReadonlyMap<
  AgentChatPermissionModeSupport,
  AgentChatPermissionModeSupport
> = new Map(
  Object.values(AGENT_CHAT_PERMISSION_MODES_BY_AGENT).flatMap((support) =>
    support
      ? [[support, { modes: support.modes.filter((mode) => mode !== 'full-access') }] as const]
      : []
  )
)

export function isNativeChatAgent(agent: string): agent is NativeChatAgent {
  return NATIVE_CHAT_AGENTS.some((entry) => entry === agent)
}

/** A native chat that asks no approvals, so it always runs with every tool its agent has. */
export function chatAsksNoApprovals(agent: string): boolean {
  return isNativeChatAgent(agent) && AGENT_CHAT_PERMISSION_MODES_BY_AGENT[agent] === null
}

/** The modes a chat of `agent` can be saved in, whatever a team allows now. Use it only to record a
 *  choice, so the choice outlives a team's rule; launch and display read `agentChatPermissionModes`. */
export function savableChatPermissionModes(
  agent: string,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionModeSupport | null {
  if (isNativeChatAgent(agent)) {
    return AGENT_CHAT_PERMISSION_MODES_BY_AGENT[agent]
  }
  return declaredModes?.length ? { modes: declaredModes } : null
}

/** A pending switch has no running Vibe account to confirm Smart approval. */
export function permissionModeOfferedOnSwitch(
  agent: string | undefined,
  mode: string | undefined
): boolean {
  return agent !== 'mistral-vibe' || mode !== 'auto'
}

export function vibeAutoPermissionOffered(
  smartListed: boolean | undefined,
  reportedMode: string | null | undefined
): boolean {
  return (
    smartListed === true &&
    (reportedMode === 'ask' || reportedMode === 'accept-edits' || reportedMode === 'auto')
  )
}

/** The one table of which agents' chats offer which modes; null keeps following Agent Permissions.
 *  A team that blocks full access takes it out of every agent's modes, so a saved one asks. */
export function agentChatPermissionModes(agent: string): AgentChatPermissionModeSupport | null {
  const support = savableChatPermissionModes(agent)
  return support && isAgentFullAccessBlocked()
    ? (WITHOUT_FULL_ACCESS.get(support) ?? support)
    : support
}

/** Resolves built-in permission modes first, falling back to host-advertised modes for custom agents. */
export function structuredAgentPermissionModes(
  agent: string,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionModeSupport | null {
  const builtIn = agentChatPermissionModes(agent)
  if (builtIn) {
    return builtIn
  }
  if (!declaredModes || declaredModes.length === 0) {
    return null
  }
  const modes = isAgentFullAccessBlocked()
    ? declaredModes.filter((mode) => mode !== 'full-access')
    : declaredModes
  return modes.length > 0 ? { modes } : null
}
/** The saved choice if this agent offers it; anything else asks, never grants more access. */
export function savedChatPermissionMode(
  support: AgentChatPermissionModeSupport,
  intent: AgentChatPermissionMode
): AgentChatPermissionMode
export function savedChatPermissionMode(
  support: AgentChatPermissionModeSupport,
  intent: unknown
): AgentChatPermissionChoice
export function savedChatPermissionMode(
  support: AgentChatPermissionModeSupport,
  intent: unknown
): AgentChatPermissionChoice {
  if (intent === 'own') {
    return 'own'
  }
  return support.modes.find((mode) => mode === intent) ?? 'ask'
}
