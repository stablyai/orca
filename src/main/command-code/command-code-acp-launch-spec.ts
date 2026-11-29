import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionAccountHomePath } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { deliverCommandCodeInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Session History does not read Command Code's store, so no row links a chat to a terminal session.
const COMMAND_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

// Command Code keeps its sign-in and sessions in ~/.commandcode and reads no variable to move them,
// so a chat runs on whatever store this home selects.
const COMMAND_CODE_ACCOUNT: AcpAccountBinding = {
  // The record needs a variable name; none is read back into the child's environment.
  pin: { accountHomeVariable: 'HOME' },
  resolve: async ({ launchEnv }) => ({
    variable: 'HOME',
    path: join(launchEnv.HOME?.trim() || launchEnv.USERPROFILE?.trim() || homedir(), '.commandcode')
  }),
  // Nothing in the environment names this folder, so a home that moved would reopen the chat
  // against another store: refuse rather than silently open a different one.
  environment: (home, env) => {
    const pinned = agentSessionAccountHomePath(home)
    const current = join(env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(), '.commandcode')
    if (pinned !== current) {
      throw new Error(
        `this chat reads ${pinned ?? 'no account'}; this launch would read ${current}`
      )
    }
    return env
  }
}

export const COMMAND_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'command-code',
  command: 'command-code',
  // No bypass flag: full access approves permission requests individually.
  args: () => ['acp'],
  // A chat must not replace its own binary mid-turn.
  env: { COMMANDCODE_SKIP_UPDATES: '1' },
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('command-code')?.loginCommand ?? ['command-code', 'login'],
  account: COMMAND_CODE_ACCOUNT,
  // Its npm install lands these next to the user's other global bins.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // 1.74.0 shipped `cmd acp`; earlier releases serve no chat.
  minimumVersions: ['1.74.0'],
  // Its own modes: Standard asks, Accept Edits auto-accepts edits, Don't Ask runs with its safety
  // rails on, and Bypass skips every check.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'auto-accept',
      auto: 'dont-ask',
      'full-access': 'bypass'
    }
  },
  // Only a session lists the account's models (initialize reports none, and `--list-models` prints
  // colored text). Its ACP advertises no session/delete, so a listing session would stay in history.
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'Command Code lists its models only inside a session it cannot delete'
  },
  instructions: deliverCommandCodeInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  // `session/load` replays every earlier turn, which the chat already holds (checked on 1.93.5).
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: COMMAND_CODE_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Command Code history.
  keepsEverySession: true
}
