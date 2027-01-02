import type {
  AgentProviderSessionMetadata,
  ResumableTuiAgent
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { ompTranscriptProfileArgs } from './omp-profile'
import { hermesStateDbProfileArgs } from './hermes-profile'

/** Launch choices that the resume command must retain instead of the current picker defaults. */
export function getAgentResumeLaunchModelArgs(
  agent: TuiAgent,
  tokens: readonly string[]
): string[] {
  if (agent !== 'claude' && agent !== 'antigravity') {
    return []
  }
  const retained: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (token.startsWith('--model=') || (agent === 'antigravity' && token.startsWith('-model='))) {
      retained.push(token)
      continue
    }
    if (
      (token === '--model' || (agent === 'antigravity' && token === '-model')) &&
      index + 1 < tokens.length
    ) {
      retained.push(token, tokens[index + 1])
      index += 1
      continue
    }
    if (agent === 'antigravity') {
      if (token.startsWith('--effort=') || token.startsWith('-effort=')) {
        retained.push(token)
        continue
      }
      if ((token === '--effort' || token === '-effort') && index + 1 < tokens.length) {
        retained.push(token, tokens[index + 1])
        index += 1
      }
    }
  }
  return retained
}

/** The resolved `--model <id>` (or `--model=<id>`, or Codex's `-m <id>`) tokens, without any other launch option.
 *  The value of an option in `valueOptions` is skipped, so a prompt that reads `--model=x` names no model. */
export function findSessionModelArgs(
  tokens: readonly string[],
  shortFlag = false,
  valueOptions: readonly string[] = []
): string[] {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.startsWith('--model=')) {
      return [token]
    }
    if ((token === '--model' || (shortFlag && token === '-m')) && index + 1 < tokens.length) {
      return [token, tokens[index + 1]]
    }
    if (valueOptions.includes(token)) {
      index += 1
    }
  }
  return []
}

/** Keep per-agent resume argv separate from session metadata; type-only imports avoid runtime cycles. */
export function getAgentResumeArgv(
  agent: ResumableTuiAgent,
  providerSession: AgentProviderSessionMetadata,
  ompResumeFilePath?: string | null
): string[] | null {
  const id = providerSession.id
  switch (agent) {
    case 'codebuddy':
      return providerSession.key === 'session_id' ? ['codebuddy', '--resume', id] : null
    case 'claude':
      return providerSession.key === 'session_id'
        ? [
            'claude',
            ...(providerSession.effort ? ['--effort', providerSession.effort] : []),
            '--resume',
            id
          ]
        : null
    case 'cursor':
      return providerSession.key === 'conversation_id' ? ['cursor-agent', '--resume', id] : null
    case 'codex':
      return providerSession.key === 'session_id' ? ['codex', 'resume', id] : null
    case 'qoder-cn':
      return providerSession.key === 'session_id' ? ['qoderclicn', '--resume', id] : null
    case 'qwen-code':
      return providerSession.key === 'session_id' ? ['qwen', '--resume', id] : null
    case 'qoder':
      return providerSession.key === 'session_id' ? ['qodercli', '--resume', id] : null
    case 'gemini':
      return providerSession.key === 'session_id' ? ['gemini', '--resume', id] : null
    case 'antigravity':
      return providerSession.key === 'conversation_id' ? ['agy', '--conversation', id] : null
    case 'opencode':
      return providerSession.key === 'session_id' ? ['opencode', '--session', id] : null
    case 'opencode2':
      // Why: the launch command owns standalone/shared mode, including user overrides.
      return providerSession.key === 'session_id' ? ['opencode2', '--session', id] : null
    case 'pi':
      return providerSession.key === 'session_id' && providerSession.transcriptPath
        ? ['pi', '--session', providerSession.transcriptPath]
        : null
    case 'prime-agent':
      return providerSession.key === 'session_id' && providerSession.transcriptPath
        ? ['prime-agent', '--resume', providerSession.transcriptPath]
        : null
    case 'mimo-code':
      return providerSession.key === 'session_id' ? ['mimo', '--session', id] : null
    case 'droid':
      return providerSession.key === 'session_id' ? ['droid', '--resume', id] : null
    case 'grok':
      return providerSession.key === 'session_id' ? ['grok', '--resume', id] : null
    case 'devin':
      return providerSession.key === 'session_id' ? ['devin', '--resume', id] : null
    case 'omp': {
      if (providerSession.key !== 'session_id') {
        return null
      }
      const target = ompResumeFilePath?.trim() || providerSession.transcriptPath?.trim() || id
      return ['omp', ...ompTranscriptProfileArgs(target), '--resume', target]
    }
    // Use Copilot's documented joined spelling, matching persisted AI Vault commands across local/remote resumes.
    case 'copilot':
      return providerSession.key === 'session_id' ? ['copilot', `--resume=${id}`] : null
    // Why: Kimi resumes by id with --session; sessions are work-dir-scoped (enforced by callers).
    case 'kimi':
      return providerSession.key === 'session_id' ? ['kimi', '--session', id] : null
    case 'muse':
      return providerSession.key === 'session_id' ? ['muse', 'resume', id] : null
    case 'zcode':
      return providerSession.key === 'session_id' ? ['zcode', '--resume', id] : null
    // DSH resumes by workspace path; callers must preserve cwd.
    // Pin the backend (dsh-tui 0.14+ boots its remembered one); joined so <0.14 can't read `dsh` as a prompt.
    case 'dsh':
      return providerSession.key === 'session_id'
        ? ['dsh-tui', '--backend=dsh', '--resume', id]
        : null
    case 'jcode':
      return providerSession.key === 'session_id' ? ['jcode', '--resume', id] : null
    case 'kiro':
      return providerSession.key === 'session_id' ? ['kiro-cli', '--resume-id', id] : null
    case 'hermes':
      return providerSession.key === 'session_id'
        ? ['hermes', ...hermesStateDbProfileArgs(providerSession.transcriptPath), '--resume', id]
        : null
  }
}

/** CLI fork creates a new conversation ID so chat and terminal cannot write the same one. */
const FORK_ARGV: Partial<
  Record<ResumableTuiAgent, (providerSession: AgentProviderSessionMetadata) => string[] | null>
> = {
  claude: ({ id }) => ['claude', '--resume', id, '--fork-session'],
  codex: ({ id }) => ['codex', 'fork', id],
  grok: ({ id }) => ['grok', '--resume', id, '--fork-session'],
  pi: ({ transcriptPath }) => (transcriptPath ? ['pi', '--fork', transcriptPath] : null)
}

/** OpenCode2.0.14/OMP17.0.5/Muse fork through native session/fork then resume the copy. Refuse without host-advertised fork; OpenCode2 chats list as opencode2. */
const FORKS_THROUGH_CHAT: ReadonlySet<string> = new Set<ResumableTuiAgent>([
  'opencode',
  'opencode2',
  'omp',
  'muse'
])

/** Whether "Resume in New CLI" can open a copy of this agent's conversations at all. A row's own
 *  gate (`aiVaultSessionCliForkWorktreeId`) also checks that its copy can be made. */
export function agentForksConversations(agent: string): boolean {
  return Object.hasOwn(FORK_ARGV, agent) || FORKS_THROUGH_CHAT.has(agent)
}

export function agentForksThroughChat(agent: string): boolean {
  return FORKS_THROUGH_CHAT.has(agent)
}

export function getAgentForkArgv(
  agent: ResumableTuiAgent,
  providerSession: AgentProviderSessionMetadata
): string[] | null {
  const forkArgv = FORK_ARGV[agent]
  return forkArgv && providerSession.key === 'session_id' ? forkArgv(providerSession) : null
}
