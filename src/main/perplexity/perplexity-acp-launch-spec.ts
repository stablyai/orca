import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { PERPLEXITY_ACP_DIALECT } from '../acp/acp-dialects/perplexity-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { withoutAgentSubcommand } from '#shared/agent-launch/startup/agent-command-subcommand'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { observePerplexityChildSessions } from './perplexity-child-session-observer'
import { perplexityInstallDirectories } from './perplexity-install-directories'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share the account's sessions; `perplexity computer --resume <id>` opens one.
const PERPLEXITY_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['perplexity'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, { targetless: [], markers: ['--resume'] })
}

export const PERPLEXITY_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'perplexity',
  command: 'perplexity',
  // The Command setting may already carry the terminal session's `computer` subcommand.
  commandSettingArgs: (prefixArgs, program) =>
    withoutAgentSubcommand([program, ...prefixArgs], 'perplexity', 'computer').slice(1),
  args: () => ['computer', 'acp', '--stdio'],
  env: {},
  dialect: PERPLEXITY_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('perplexity')?.loginCommand ?? [],
  // Stands in for the home folder: sign-in, settings and sessions sit in its `.perplexity`.
  account: directoryAccountBinding('PPLX_HOME', (homePath) => homePath),
  installDirectories: ({ homePath }) => perplexityInstallDirectories(homePath),
  // The account's history gets a session only at its first prompt (checked on 2026.12.27).
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false, persistsOnPrompt: true },
  // It advertises no mcpCapabilities, and Computer takes no local stdio servers.
  botToolsOff: "Perplexity doesn't load the tools Orca passes to its chats",
  observeChildSessions: observePerplexityChildSessions,
  transcriptImport: null,
  sessionHistory: PERPLEXITY_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Perplexity history.
  keepsEverySession: true
}
