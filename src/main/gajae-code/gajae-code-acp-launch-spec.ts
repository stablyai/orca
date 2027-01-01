import { isAbsolute, join, win32 } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverGajaeCodeInstructions } from './gajae-code-acp-instructions'
import { placeGajaeCodeOpeningRule } from './gajae-code-opening-rule'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { GAJAE_CODE_ACP_DIALECT } from './gajae-code-acp-dialect'
import { startGajaeCodeBroker } from './gajae-code-broker'
import { closeGajaeCodeSessionHost } from './gajae-code-session-host'
import { GAJAE_CODE_SHARED_TOOLS } from './gajae-code-session-tool-env'
import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'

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
  const windows = process.platform === 'win32'
  const installDir = readEnvironmentVariable(input.env, 'GJC_INSTALL_DIR')?.trim()
  if (installDir && (windows ? win32.isAbsolute(installDir) : isAbsolute(installDir))) {
    return [installDir]
  }
  if (windows) {
    const localAppData =
      readEnvironmentVariable(input.env, 'LOCALAPPDATA')?.trim() ||
      win32.join(gajaeCodeUserHome(input.env), 'AppData', 'Local')
    return [win32.join(localAppData, 'gjc')]
  }
  return [join(input.homePath, '.local', 'bin')]
}

export const GAJAE_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'gajae-code',
  command: 'gjc',
  // `--mode=acp` is the documented ACP entrypoint; `gjc acp` is the same server. Do not add
  // --no-session/--session-dir/--allow-home/--no-pty: SDK-backed ACP rejects all of them.
  args: () => ['--mode=acp'],
  // A PTY overlay would draw into a session ACP cannot answer; GJC also defaults to its TUI.
  env: { GJC_NO_PTY: '1' },
  dialect: GAJAE_CODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('gajae-code')?.loginCommand ?? [],
  account: directoryAccountBinding('GJC_CODING_AGENT_DIR', (_homePath, env) =>
    resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env))
  ),
  installDirectories: gajaeCodeInstallDirectories,
  // First GJC release verified end-to-end against Orca's ACP client.
  minimumVersions: ['0.22.3'],
  // The Windows npm shim may fail before Bun starts; keep looking for a working installation.
  ...(process.platform === 'win32' ? { refusedVersionIsAnotherProgram: true } : {}),
  // The chat's model list follows its account, so the disposable listing runs in a private folder.
  modelDiscovery: {
    kind: 'session',
    // GJC's `session/new` reports the model its settings start it on.
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    // GJC ACP reads the workspace's `.gjc` skills/instructions, so a chat-folder probe sees them.
    listsCommandsInChatFolder: true,
    aroundCommandSessionOpen: (cwd) => placeGajaeCodeOpeningRule(cwd, '')
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveGajaeCodeHomeForEnv(env, homePath), 'config.yml'),
    join(resolveGajaeCodeHomeForEnv(env, homePath), 'models.yml')
  ],
  instructions: deliverGajaeCodeInstructions,
  startSharedProcess: startGajaeCodeBroker,
  endSessionHost: closeGajaeCodeSessionHost,
  sharedToolProcess: GAJAE_CODE_SHARED_TOOLS,
  // GJC refuses to open a session with an MCP command that is not an absolute path.
  absoluteMcpCommands: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: GAJAE_CODE_SESSION_HISTORY
}
