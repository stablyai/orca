import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'

export const ZCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['zcode'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}
