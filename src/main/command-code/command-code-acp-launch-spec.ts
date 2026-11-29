import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionAccountHomePath } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { deliverCommandCodeInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Session History does not read Command Code's store, so no row links a chat to a terminal session.
const COMMAND_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  // No rows to read, but its own resume still cannot join a conversation a chat owns.
  resumeBinaries: ['command-code'],
  rowSessionId: (link) => link.handle.nativeId,
  // Everything after `--` is prompt text, so a `--resume` there is no resume.
  parseResumeArgs: (args) => {
    const terminator = args.indexOf('--')
    return resumeInvocationFromOptions(terminator === -1 ? args : args.slice(0, terminator), {
      targetless: [],
      markers: ['--resume']
    })
  }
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
  // The store follows HOME, so the child is pointed at the home the chat was created under, even
  // when the shell's own HOME moved; each variable the child has follows it.
  environment: (home, env) => {
    const folder = dirname(agentSessionAccountHomePath(home) ?? join(homedir(), '.commandcode'))
    return {
      ...env,
      ...(env.HOME === undefined ? {} : { HOME: folder }),
      ...(env.USERPROFILE === undefined ? {} : { USERPROFILE: folder })
    }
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
