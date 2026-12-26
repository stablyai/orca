import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { placeTraeOpeningRule } from './trae-opening-rule'

const TRAE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['trae'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    if (args[0] === 'resume') {
      const target = args[1] && !args[1].startsWith('-') ? args[1] : null
      return { target }
    }
    return null
  }
}

// TRAE CLI reads `.trae/rules/*.md`; the rule exists only while a session opens, like Cursor's.
const TRAE_INSTRUCTIONS: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text }) => ({
    aroundSessionOpen: (cwd) => placeTraeOpeningRule(cwd, text)
  })
}

export function traeInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string>> = {}
): string[] {
  const defaults =
    platform === 'win32'
      ? [
          join(homePath, 'AppData', 'Local', 'Programs', 'TraeCLI', 'bin'),
          join(homePath, 'AppData', 'Local', 'TraeCLI', 'current')
        ]
      : [join(homePath, '.local', 'bin'), join(homePath, '.trae', 'bin')]
  const override = env.TRAECLI_HOME?.trim()
  // The override is searched first, with the platform defaults kept as a fallback.
  return override ? [override, ...defaults.filter((dir) => dir !== override)] : defaults
}

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'traecli',
  // `acp serve` is the ACP stdio server; `--yolo` skips its confirmations under full access.
  args: ({ fullAccess }) => ['acp', 'serve', ...(fullAccess ? ['--yolo'] : [])],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('trae')?.loginCommand ?? [],
  account: directoryAccountBinding('TRAECLI_HOME', (homePath) => join(homePath, '.trae')),
  installDirectories: ({ env, homePath }) =>
    traeInstallDirectories(homePath, process.platform, env),
  // Its ACP session lists the account's models; new accounts can also be signed in from the CLI.
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  instructions: TRAE_INSTRUCTIONS,
  instructionsInWorkspace: true,
  transcriptImport: null,
  sessionHistory: TRAE_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's TRAE history.
  keepsEverySession: true
}
