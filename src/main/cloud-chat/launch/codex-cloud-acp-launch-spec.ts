import { join } from 'node:path'
import { agentSessionSetupFor } from '../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { directoryAccountBinding } from '../../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { CLOUD_CHAT_ACP_DIALECT } from './cloud-chat-acp-dialect'

/** Resolves the user's own Codex; `withCloudChatBridge` then runs it once per message. */
export const CODEX_CLOUD_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codex-cloud',
  command: 'codex',
  args: () => [],
  env: {},
  dialect: CLOUD_CHAT_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('codex')?.loginCommand ?? [],
  account: directoryAccountBinding('CODEX_HOME', (homePath) => join(homePath, '.codex')),
  installDirectories: () => [],
  // The release checked live to start, continue and stop cloud threads.
  minimumVersions: ['0.178.0'],
  modelDiscovery: { kind: 'unavailable', reason: 'Codex picks the model of a cloud thread' },
  botToolsOff: "Codex cloud chats can't reach the tools on this computer",
  transcriptImport: null,
  // Cloud threads stay out of the history and resume commands on this computer.
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  // A naming task would leave a thread of its own in the user's Codex.
  keepsEverySession: true,
  resumePreference: 'resume'
}
