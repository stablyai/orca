import { titleShowsNoAgent } from '#shared/agent-status/process/shell-process-detection'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { resolveCompatibleAgentTypeForOwner } from '#shared/agent-status/title/agent-title-owner'
import { resolveExplicitTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export const TITLE_AGENT_LABEL_TO_TYPE: Record<string, AgentType> = {
  'Claude Code': 'claude',
  'Claude Agent Teams': 'claude-agent-teams',
  OpenClaude: 'openclaude',
  Codex: 'codex',
  'Qoder CLI': 'qoder',
  'Qoder CLI CN': 'qoder-cn',
  'Gemini CLI': 'gemini',
  'GitHub Copilot': 'copilot',
  Grok: 'grok',
  Devin: 'devin',
  ZCode: 'zcode',
  Jcode: 'jcode',
  'Gajae Code': 'gajae-code',
  Antigravity: 'antigravity',
  OpenCode: 'opencode',
  'OpenCode 2': 'opencode2',
  'MiMo Code': 'mimo-code',
  'MiniMax Code': 'minimax-code',
  Aider: 'aider',
  Cursor: 'cursor',
  Droid: 'droid',
  Hermes: 'hermes',
  'DeepSeek Build': 'dsb',
  'DeepSeek Harness': 'dsh',
  Pi: 'pi',
  OMP: 'omp',
  'Prime Agent': 'prime-agent',
  'Command Code': 'command-code',
  'Qwen Code': 'qwen-code',
  OpenClaw: 'openclaw'
}

export function resolveTitleDerivedAgentType(
  title: string,
  _label: string,
  _ownerAgentType?: AgentType | null
): AgentType | null {
  const admittedAgent = resolveExplicitTerminalTitleAgentType(title)
  return admittedAgent
    ? (Object.values(TITLE_AGENT_LABEL_TO_TYPE).find((agent) => agent === admittedAgent) ??
        'unknown')
    : null
}

/** The pane's foreground-process read as the tracker publishes it; routing fields are omitted. */
export type TitleDerivedPaneForeground = Pick<
  PaneForegroundAgentEntry,
  'agent' | 'agentEvidence' | 'shellForeground'
>

/** Live process identity; shell evidence retires it, but blank/default tab titles do not. */
export function processReadAgent(
  foreground: TitleDerivedPaneForeground | undefined,
  title: string
): AgentType | null {
  return foreground?.agentEvidence !== 'process-read' ||
    foreground.shellForeground ||
    titleShowsNoAgent(title)
    ? null
    : foreground.agent
}

/** Prefer live process identity, then title identity, then an active launch fallback. */
export function resolveTitleDerivedPaneAgent(args: {
  title: string
  titleShowsActivity: boolean
  titleAgentType: AgentType | null
  launchAgentType: AgentType | null
  foreground: TitleDerivedPaneForeground | undefined
}): AgentType | null {
  const processAgent = processReadAgent(args.foreground, args.title)
  // Why: OMP's nested pi process must not take an OMP-launched pane from its owner.
  const ownedProcessAgent = processAgent
    ? (resolveCompatibleAgentTypeForOwner(processAgent, args.launchAgentType) ?? processAgent)
    : null
  return (
    ownedProcessAgent ??
    args.titleAgentType ??
    (args.titleShowsActivity ? args.launchAgentType : null)
  )
}
