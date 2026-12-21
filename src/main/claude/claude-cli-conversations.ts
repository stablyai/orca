import { homedir } from 'node:os'
import { join } from 'node:path'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import {
  directoryTranscriptImport,
  resumeInvocationFromOptions,
  type StructuredAgentResumeInvocation,
  type StructuredAgentCliConversations,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const CLAUDE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'projects'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    selectedAccountHomePath,
    join(homedir(), '.claude'),
    ...(getClaudeProfileRouter()?.accountHomes() ?? [])
  ],
  findTranscript: ({ providerSessionId, store, workspaceCwd, strictErrors }) =>
    resolveSessionFilePath('claude', providerSessionId, {
      claudeProjectsDir: store,
      cwd: workspaceCwd,
      strictErrors
    }),
  admitLinkedSessionFolders: true
})

const CLAUDE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['claude'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseClaudeResumeArgs
}

export const CLAUDE_CLI_CONVERSATIONS: StructuredAgentCliConversations = {
  transcriptImport: CLAUDE_TRANSCRIPT_IMPORT,
  sessionHistory: CLAUDE_SESSION_HISTORY
}

export function parseClaudeResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  // Flags and session IDs compare without case, including -C.
  const folded = args.map((token) => token.toLowerCase())
  if (folded.includes('--fork-session')) {
    // Forks avoid a second writer unless --session-id explicitly chooses the output conversation.
    return resumeInvocationFromOptions(folded, {
      targetless: [],
      markers: ['--session-id']
    })
  }
  // --continue/-c take no ID; a following token is a prompt.
  return resumeInvocationFromOptions(folded, {
    targetless: ['--continue', '-c'],
    markers: ['--resume', '-r', '--session-id']
  })
}
