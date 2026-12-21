import type { TuiAgent } from './tui-agent'
import { isTuiAgent } from './tui-agent-config'

const MAX_AGENT_SESSION_NAME_CHARS = 200

/** A name the agent's rename command would misread; Orca then leaves the session's name alone. */
type AgentSessionNameRefusal = 'double-quote' | 'leading-dash'

type AgentSessionRenameCommand = {
  verb: '/rename' | '/name' | '/title'
  /** `typed`: one key per write, for TUIs that take a pasted slash command as prose. */
  delivery: 'paste' | 'typed'
  refuses?: readonly AgentSessionNameRefusal[]
}

/** Each TUI's own command that names its session, as its released CLI takes it. Absent agents have
 *  none: OpenCode 1.x and Goose send `/rename` to the model as a prompt; Gemini and Amp have no command. */
const AGENT_SESSION_RENAME_COMMANDS: Partial<Record<TuiAgent, AgentSessionRenameCommand>> = {
  claude: { verb: '/rename', delivery: 'paste' },
  'claude-agent-teams': { verb: '/rename', delivery: 'paste' },
  openclaude: { verb: '/rename', delivery: 'paste' },
  // Why typed: Codex takes a pasted slash command as prose for the model.
  codex: { verb: '/rename', delivery: 'typed' },
  omp: { verb: '/rename', delivery: 'paste' },
  antigravity: { verb: '/rename', delivery: 'paste' },
  opencode2: { verb: '/rename', delivery: 'paste' },
  cursor: { verb: '/rename', delivery: 'paste' },
  copilot: { verb: '/rename', delivery: 'paste', refuses: ['double-quote'] },
  // Why: Qwen Code and Grok read a name starting with `-` as their own flags.
  'qwen-code': { verb: '/rename', delivery: 'paste', refuses: ['leading-dash'] },
  grok: { verb: '/rename', delivery: 'paste', refuses: ['leading-dash'] },
  qoder: { verb: '/rename', delivery: 'paste' },
  'qoder-cn': { verb: '/rename', delivery: 'paste' },
  codebuddy: { verb: '/rename', delivery: 'paste' },
  droid: { verb: '/rename', delivery: 'paste' },
  pi: { verb: '/name', delivery: 'paste' },
  'prime-agent': { verb: '/name', delivery: 'paste' },
  kimi: { verb: '/title', delivery: 'paste' },
  hermes: { verb: '/title', delivery: 'paste' }
}

const REFUSED_NAMES: Record<AgentSessionNameRefusal, (name: string) => boolean> = {
  'double-quote': (name) => name.includes('"'),
  'leading-dash': (name) => name.startsWith('-')
}

export type AgentSessionRename = {
  /** The session name as the agent will store it. */
  name: string
  /** The command line, without its Enter. */
  text: string
  delivery: AgentSessionRenameCommand['delivery']
}

/** A tab title as one command-safe line of at most 200 characters; null when nothing is left. */
function normalizeAgentSessionName(title: string | null): string | null {
  const line = (title ?? '')
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]/gu, ' ')
    // Control characters (^C, ESC) would act on the agent's prompt instead of naming the session.
    .replace(/\p{Cc}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return [...line].slice(0, MAX_AGENT_SESSION_NAME_CHARS).join('').trimEnd() || null
}

/** The agent's own command naming its session `title`; null when it has none or would misread the name. */
export function buildAgentSessionRename(
  agent: string | null | undefined,
  title: string | null
): AgentSessionRename | null {
  const command = isTuiAgent(agent) ? AGENT_SESSION_RENAME_COMMANDS[agent] : undefined
  const name = command ? normalizeAgentSessionName(title) : null
  if (!command || !name || command.refuses?.some((refusal) => REFUSED_NAMES[refusal](name))) {
    return null
  }
  return { name, text: `${command.verb} ${name}`, delivery: command.delivery }
}
