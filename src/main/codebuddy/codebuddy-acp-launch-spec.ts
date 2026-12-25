import { homedir } from 'node:os'
import { join } from 'node:path'
import { codeBuddyLegacyModels } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy'
import {
  compareAppVersions,
  isValidAppVersion,
  isPrereleaseAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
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

const MINIMUM_CHAT_VERSION = '2.121.0'

export const CODEBUDDY_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codebuddy',
  command: 'codebuddy',
  args: ({ model }) => ['--acp', ...(model ? ['--model', model] : [])],
  launchesWithModel: 'verify',
  env: {},
  dialect: CODEBUDDY_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('codebuddy')?.loginCommand ?? [],
  account: CODEBUDDY_ACCOUNT,
  // The native installer's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // 2.121.0 added the Full Access mode Orca's full access selects.
  minimumVersions: [MINIMUM_CHAT_VERSION],
  // Its Bypass Permissions mode still asks before risky commands; Full Access asks nothing.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'fullAccess'
    }
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    listsOnDemand: true,
    startsInChatFolder: true,
    ephemeralSession: {
      // Null masks merged settings hooks without dropping authentication or endpoint settings.
      args: ['--no-session-persistence', '--strict-mcp-config', '--settings', '{"hooks":null}'],
      minimumVersion: '2.125.5',
      legacyModels: (version) =>
        isValidAppVersion(version) &&
        !isPrereleaseAppVersion(version) &&
        compareAppVersions(version, MINIMUM_CHAT_VERSION) >= 0 &&
        compareAppVersions(version, '2.125.4') <= 0
          ? codeBuddyLegacyModels()
          : undefined,
      env: { CODEBUDDY_DISABLE_PRODUCT_CACHE: '1' },
      configuredModel: async (env, runAgent) => {
        if (env.CODEBUDDY_MODEL) {
          return env.CODEBUDDY_MODEL
        }
        const lines = (await runAgent(['config', 'get', 'model'])).trim().split(/\r?\n/u)
        const [model] = lines
        return model && lines.every((line) => line === model) ? model : undefined
      }
    }
  },
  modelConfigFiles: ({ env, homePath, directory }) => {
    const account = env.CODEBUDDY_CONFIG_DIR ?? join(homePath, '.codebuddy')
    const project = join(directory, '.codebuddy')
    return [
      join(account, 'models.json'),
      join(account, 'settings.json'),
      join(project, 'models.json'),
      join(project, 'settings.json'),
      join(project, 'settings.local.json')
    ]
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
