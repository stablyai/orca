import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverGajaeCodeInstructions } from './gajae-code-acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { GAJAE_CODE_ACP_DIALECT } from './gajae-code-acp-dialect'
import {
  readGajaeCodeConfiguredModel,
  resolveGajaeCodeHomeForEnv
} from './gajae-code-configured-model'

// Chats and terminals share ~/.gjc/agent sessions; `gjc --resume <id>` reopens one by id.
const GAJAE_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['gajae-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

function gajaeCodeInstallDirectories(input: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  const installDir = input.env.GJC_INSTALL_DIR?.trim()
  if (installDir && isAbsolute(installDir)) {
    return [installDir]
  }
  if (process.platform === 'win32') {
    const localAppData = input.env.LOCALAPPDATA?.trim() || join(input.homePath, 'AppData', 'Local')
    return [join(localAppData, 'gjc')]
  }
  return [join(input.homePath, '.local', 'bin')]
}

export const GAJAE_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'gajae-code',
  command: 'gjc',
  // `--mode=acp` is the documented ACP entrypoint; `gjc acp` is the same server. Do not add
  // --no-session/--session-dir/--allow-home/--no-pty: SDK-backed ACP rejects all of them.
  args: ({ model }) => ['--mode=acp', ...(model ? ['--model', model] : [])],
  // A PTY overlay would draw into a session ACP cannot answer; GJC also defaults to its TUI.
  env: { GJC_NO_PTY: '1' },
  dialect: GAJAE_CODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('gajae-code')?.loginCommand ?? [],
  account: directoryAccountBinding('GJC_CODING_AGENT_DIR', (homePath, env) =>
    resolveGajaeCodeHomeForEnv(env, homePath)
  ),
  installDirectories: gajaeCodeInstallDirectories,
  // First GJC release verified end-to-end against Orca's ACP client.
  minimumVersions: ['0.22.3'],
  // The chat's model list follows its account, so the disposable listing runs in a private folder.
  modelDiscovery: {
    kind: 'session',
    // GJC's `session/new` reports the model its settings start it on.
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    // GJC ACP reads the workspace's `.gjc` skills/instructions, so a chat-folder probe sees them.
    listsCommandsInChatFolder: true
  },
  // `--model` must be a canonical provider/id the ACP session can apply.
  launchesWithModel: true,
  configuredModel: (env) =>
    readGajaeCodeConfiguredModel(
      env,
      env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(),
      process.platform,
      true
    ),
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveGajaeCodeHomeForEnv(env, homePath), 'config.yml'),
    join(resolveGajaeCodeHomeForEnv(env, homePath), 'models.yml')
  ],
  instructions: deliverGajaeCodeInstructions,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: GAJAE_CODE_SESSION_HISTORY
}
