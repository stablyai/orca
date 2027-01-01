import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { CODEBUDDY_ACP_DIALECT } from '../acp/acp-dialects/codebuddy-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCodeBuddyInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { parseClaudeResumeArgs } from '../claude/claude-cli-conversations'
import {
  isWorkBuddyBundledCodebuddyCommand,
  isWorkBuddyElectronExecutable,
  resolveWorkBuddyAuthEnv,
  resolveWorkBuddyLaunchCommand
} from './workbuddy-bundled-cli'

// Chats and terminals share CodeBuddy's session store, which Session History lists.
const CODEBUDDY_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['codebuddy'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseCodeBuddyResumeArgs
}

// Same flag names as Claude Code, but a fork without a --resume ID reads the --session-id
// conversation and writes a random new one, and outside a fork --session-id wins over --resume.
function parseCodeBuddyResumeArgs(args: readonly string[]): StructuredAgentResumeInvocation | null {
  const folded = args.map((token) => token.toLowerCase())
  const sessionId = resumeInvocationFromOptions(folded, {
    targetless: [],
    markers: ['--session-id']
  })
  if (!folded.includes('--fork-session')) {
    if (sessionId) {
      return sessionId
    }
    const parsed = parseClaudeResumeArgs(folded)
    // CodeBuddy's lossy project-bucket layout differs from Claude's; keep targetless resumes global.
    return parsed ? { target: parsed.target } : null
  }
  const resumeId = resumeInvocationFromOptions(folded, {
    targetless: [],
    markers: ['--resume', '-r']
  })
  return resumeId?.target ? sessionId : null
}

const configDirectory = directoryAccountBinding('CODEBUDDY_CONFIG_DIR', (homePath) =>
  join(homePath, '.codebuddy')
)

// Setting the variable, even to its default, moves CodeBuddy's own MCP servers file from
// ~/.codebuddy.json into the folder, so a chat on the default folder leaves it unset.
const CODEBUDDY_ACCOUNT: AcpAccountBinding = {
  ...configDirectory,
  environment: (home, env) => {
    const pinned = configDirectory.environment(home, env)
    const defaultFolder = join(homedir(), '.codebuddy')
    return env.CODEBUDDY_CONFIG_DIR === undefined && pinned.CODEBUDDY_CONFIG_DIR === defaultFolder
      ? env
      : pinned
  }
}

export const CODEBUDDY_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codebuddy',
  command: 'codebuddy',
  args: () => ['--acp'],
  env: {},
  dialect: CODEBUDDY_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('codebuddy')?.loginCommand ?? [],
  account: CODEBUDDY_ACCOUNT,
  // The native installer's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  fallbackLaunchCommand: resolveWorkBuddyLaunchCommand,
  specForCommand: (command, prefixArgs = []) => {
    if (isWorkBuddyBundledCodebuddyCommand(command)) {
      return WORKBUDDY_BUNDLED_LAUNCH_SPEC
    }
    const runsBundledScript = prefixArgs.some(
      (arg) => !arg.startsWith('-') && isWorkBuddyBundledCodebuddyCommand(arg, command)
    )
    if (!runsBundledScript) {
      return CODEBUDDY_LAUNCH_SPEC
    }
    return isWorkBuddyElectronExecutable(command)
      ? WORKBUDDY_ELECTRON_BUNDLED_LAUNCH_SPEC
      : WORKBUDDY_BUNDLED_LAUNCH_SPEC
  },
  // 2.121.0 added the Full Access mode Orca's full access selects.
  minimumVersions: ['2.121.0'],
  // Its Bypass Permissions mode still asks before risky commands; Full Access asks nothing.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'fullAccess'
    }
  },
  // Only a session lists models, and CodeBuddy cannot delete a listing session.
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'CodeBuddy lists its models only inside a session it cannot delete'
  },
  instructions: deliverCodeBuddyInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: CODEBUDDY_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's CodeBuddy history.
  keepsEverySession: true
}

// WorkBuddy's bundled CLI serves ACP only from its lite bundle; the default HTTP password auth stays on.
const WORKBUDDY_BUNDLED_LAUNCH_SPEC: AcpLaunchSpec = {
  ...CODEBUDDY_LAUNCH_SPEC,
  args: () => ['--serve', '--acp', '--acp-transport', 'stdio'],
  // The bundle has no `codebuddy` command or terminal UI, so its sign-in is the WorkBuddy app's.
  dialect: { ...CODEBUDDY_ACP_DIALECT, signInAccount: 'bundled' },
  loginCommand: [],
  resolveEnv: resolveWorkBuddyAuthEnv,
  env: { ...CODEBUDDY_LAUNCH_SPEC.env, CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1' }
}

const WORKBUDDY_ELECTRON_BUNDLED_LAUNCH_SPEC: AcpLaunchSpec = {
  ...WORKBUDDY_BUNDLED_LAUNCH_SPEC,
  env: {
    ...WORKBUDDY_BUNDLED_LAUNCH_SPEC.env,
    ELECTRON_RUN_AS_NODE: '1',
    // Makes the bundled CLI strip ELECTRON_RUN_AS_NODE from the shell commands it runs.
    CODEBUDDY_NODE_RUN_AS_NODE: '1'
  }
}
