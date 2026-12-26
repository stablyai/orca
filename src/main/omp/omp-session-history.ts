import { isAbsolute } from 'node:path'
import { sessionIdFromFileName } from '../ai-vault/parsing/session-scanner-accumulator'
import {
  resumeInvocationFromOptions,
  sessionFileResumeTargetMatches,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

export const OMP_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['omp'],
  // RPC handles name the transcript file; History rows key on the conversation ID its name ends with.
  rowSessionId: (link) =>
    isAbsolute(link.handle.nativeId)
      ? sessionIdFromFileName(link.handle.nativeId)
      : link.handle.nativeId,
  // A bare `--resume` opens the picker; `--fork <session>` writes a new session and resumes none.
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume', '--session']
    }),
  resumeTargetMatches: sessionFileResumeTargetMatches
}
