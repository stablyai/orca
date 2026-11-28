import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// jcode session ids are `session_<name>_<millis>[_<hex>]` filename stems; --resume also takes
// the memorable name or a custom title, which Orca cannot verify, so only the id and its
// embedded name count as ownership evidence.
function jcodeSessionName(rowSessionId: string): string | null {
  return /^session_([A-Za-z0-9-]+)_[0-9]+(?:_[0-9a-f]+)?$/i.exec(rowSessionId)?.[1] ?? null
}

function jcodeResumeTargetMatches(target: string, rowSessionId: string): boolean {
  if (target.toLowerCase() === rowSessionId.toLowerCase()) {
    return true
  }
  const name = jcodeSessionName(rowSessionId)
  return name !== null && name.toLowerCase() === target.toLowerCase()
}

export const JCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['jcode'],
  rowSessionId: (link) => link.handle.nativeId,
  // A bare `--resume` opens jcode's picker; `--resume=<id>` spells the same flag inline.
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, { targetless: [], markers: ['--resume'] }),
  resumeTargetMatches: jcodeResumeTargetMatches
}
