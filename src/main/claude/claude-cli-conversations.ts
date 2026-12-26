import { defaultAgentHomeDir } from '../../shared/app-profiles/app-profile-homes'
import { agentRequiredValueOptions } from '../../shared/agent-session/options/launch/agent-session-option-agent-args'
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
    defaultAgentHomeDir('CLAUDE_CONFIG_DIR', '.claude'),
    ...(getClaudeProfileRouter()?.accountHomes() ?? [])
  ],
  findTranscript: ({ providerSessionId, store, workspaceCwd, strictErrors }) =>
    resolveSessionFilePath('claude', providerSessionId, {
      claudeProjectsDir: store,
      cwd: workspaceCwd,
      strictErrors
    })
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

// Includes short clusters that hide -w or a resume value, but not a lone -r.
const LEAVES_DIRECTORY_OPTION = /^(?:--(?:worktree|from-pr|teleport|tmux)(?:=|$)|-(?!-|r$).*[rw])/s

// These name or continue a conversation; --bg copies one without showing the picker.
const SKIPS_PICKER_OPTION = /^(?:--resume=|--(?:session-id|bg|background)(?:=|$)|-(?!-).*c)/s

function opensClaudeResumePicker(options: readonly string[]): boolean {
  return options.every((token, index) => {
    if (token === '--resume' || token === '-r') {
      return options[index + 1]?.startsWith('-') ?? true
    }
    return !LEAVES_DIRECTORY_OPTION.test(token) && !SKIPS_PICKER_OPTION.test(token)
  })
}

export function parseClaudeResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  // Flags and session IDs compare without case, including -C.
  const required = agentRequiredValueOptions('claude')
  const folded: string[] = []
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    // A dash-leading operand is data, even when it spells --continue or --fork-session.
    folded.push(token.toLowerCase())
    if (token !== '--session-id' && required.includes(token)) {
      i++
    }
  }
  if (folded.includes('--fork-session')) {
    // Forks avoid a second writer unless --session-id explicitly chooses the output conversation.
    return resumeInvocationFromOptions(folded, {
      targetless: [],
      markers: ['--session-id']
    })
  }
  const hasContinue = folded.includes('--continue') || folded.includes('-c')
  const marker = resumeInvocationFromOptions(folded, {
    targetless: [],
    markers: ['--resume', '-r', '--session-id']
  })
  // Combining --continue with another resume flag or --worktree cannot stay provably scoped to cwd.
  if (marker) {
    if (hasContinue) {
      return { target: null }
    }
    return opensClaudeResumePicker(folded) ? { target: null, opensPicker: true } : marker
  }
  if (hasContinue) {
    return folded.some((token) => LEAVES_DIRECTORY_OPTION.test(token))
      ? { target: null }
      : { target: null, scope: 'cwd' }
  }
  return null
}
