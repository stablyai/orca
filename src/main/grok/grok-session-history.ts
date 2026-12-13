import {
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

export const GROK_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['grok'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    // `--fork-session` resumes into a new session id, so it writes no owned one.
    if (args.includes('--fork-session')) {
      return null
    }
    return titleSearchResumeAsTargetless(
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume', '--load']
      })
    )
  }
}
