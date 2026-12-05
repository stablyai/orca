import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { OPENCODE_ACP_DIALECT } from '../acp/acp-dialects/opencode-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCodeMakerInstructions } from '../acp/launch/acp-instructions'
import {
  OPENCODE_MODEL_LISTING_ARGS,
  parseOpenCodeModelListing
} from '../opencode/model-launch/opencode-model-catalog-listing'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'

// An OpenCode 1.x fork; sign-in and sessions live under `<XDG_DATA_HOME>/codemaker`.
export const CODEMAKER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codemaker',
  command: 'codemaker',
  // No bypass flag; full access approves permission requests individually.
  args: () => ['acp'],
  // OpenCode 1.x cannot answer ACP questions, and an in-place auto-update would replace the server mid-chat.
  env: {
    CODEMAKER_ENABLE_QUESTION_TOOL: 'false',
    CODEMAKER_DISABLE_AUTOUPDATE: 'true'
  },
  dialect: OPENCODE_ACP_DIALECT,
  historyCatchUp: 'user-message-id',
  loginCommand: agentSessionSetupFor('codemaker')?.loginCommand ?? [],
  account: directoryAccountBinding('XDG_DATA_HOME', (homePath) =>
    join(homePath, '.local', 'share')
  ),
  // The installer's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.codemaker', 'bin')],
  modelDiscovery: {
    kind: 'command',
    args: OPENCODE_MODEL_LISTING_ARGS,
    parse: parseOpenCodeModelListing,
    listingNamesConfiguredModel: false
  },
  instructions: deliverCodeMakerInstructions,
  compaction: true,
  transcriptImport: null,
  // Session History does not read CodeMaker's store, so no row links a chat to its terminal sessions.
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  }
}
