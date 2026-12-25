import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { CODEM_ACP_DIALECT } from '../acp/acp-dialects/codem-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCodemInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { CODEM_MODEL_LISTING_ARGS, parseCodemModelListing } from './codem-model-listing'

// Chats and the TUI share CodeM's session store at `$CODEM_HOME/sessions/<cwd hash>/<id>.jsonl`;
// all three of its resume flags parse, and the CLI's own hint is `codem --session <id>`.
const CODEM_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['codem'],
  resumeAgents: ['codem'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['--continue'],
      markers: ['--resume', '--session']
    })
}

// CodeM serves ACP only from its `acp` subcommand (`codem --acp` is rejected), and its ACP refuses
// session/set_model, set_mode, set_config_option and cancel with -32601: the model is a launch
// argument, efforts and permission modes have no live setter, and Stop ends the child instead.
export const CODEM_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codem',
  command: 'codem',
  // No bypass flag: full access answers the agent's permission requests, as Goose and Cline do.
  args: ({ model }) => ['acp', ...(model ? ['--model', model] : [])],
  launchesWithModel: true,
  // Its ACP has no model setter, so a reopened chat keeps its picked model only from the launch line.
  launchesWithModelOnResume: true,
  env: {},
  dialect: CODEM_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('codem')?.loginCommand ?? [],
  // The shim and codem.js both read CODEM_HOME; its default is where the installer puts the runtime.
  account: directoryAccountBinding('CODEM_HOME', (homePath) => join(homePath, '.codem')),
  // The generated launcher's folder on POSIX, and the install scripts' folder on both platforms.
  installDirectories: ({ homePath }) => [
    join(homePath, '.local', 'bin'),
    join(homePath, '.codem', 'bin')
  ],
  // No minimum: the shim reports 0.1.x while the runtime it execs reports 0.8.x, so no floor names
  // the release that serves ACP.
  modelDiscovery: {
    kind: 'command',
    args: CODEM_MODEL_LISTING_ARGS,
    parse: parseCodemModelListing,
    listingNamesConfiguredModel: false
  },
  instructions: deliverCodemInstructions,
  // `session/new` refuses a stdio server whose command is not an absolute path (-32602, 0.1.295).
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: CODEM_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's CodeM history.
  keepsEverySession: true
}
