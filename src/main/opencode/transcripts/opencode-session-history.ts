import {
  resumeInvocationFromOptions,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'

/** OpenCode and its 1.x forks (Kilo, MiMo) share this resume grammar. */
function parseOpenCodeFamilyResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  // `--fork` continues into a new session, so it writes no owned one.
  return args.includes('--fork')
    ? null
    : resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-s', '--session']
      })
}

export const OPENCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['opencode', 'opencode2'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseOpenCodeFamilyResumeArgs
}

// Session History does not list fork rows, but a terminal `-s/-c` resumes the same store a chat owns.
export function openCodeForkSessionHistory(
  agent: 'kilo' | 'mimo-code'
): StructuredAgentSessionHistory {
  return {
    rowAgents: [],
    resumeAgents: [agent],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: parseOpenCodeFamilyResumeArgs
  }
}
