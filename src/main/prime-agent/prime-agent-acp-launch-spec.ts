import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { PRIME_AGENT_ACP_DIALECT } from '../acp/acp-dialects/prime-agent-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverPrimeAgentInstructions } from '../acp/launch/acp-instructions'
import type { AcpSkillRootsLoader } from '../acp/launch/acp-skill-roots'
import { PRIMARY_AGENT_DIR_ENV_BY_KIND } from '../../shared/agent-launch/catalog/pi-agent-kind'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import {
  resumeInvocationFromOptions,
  sessionFileResumeTargetMatches,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const PRIME_AGENT_AGENT_DIR_ENV = PRIMARY_AGENT_DIR_ENV_BY_KIND['prime-agent']

// Terminal and ACP sessions share Prime Agent's store; `--resume` takes a saved session path.
const PRIME_AGENT_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['prime-agent'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    }),
  resumeTargetMatches: sessionFileResumeTargetMatches
}

// Prime Agent loads each skill folder `--skill` names, like Pi and Auggie.
export const loadPrimeAgentSkillRoots: AcpSkillRootsLoader = async ({ roots }) =>
  roots.length > 0
    ? {
        loaded: roots,
        pluginDirs: [],
        args: roots.flatMap((root) => ['--skill', root.skillsRoot])
      }
    : null

function primeAgentDefaultAgentDir(homePath: string): string {
  return join(homePath, '.prime', 'agent')
}

function primeAgentAgentDir(env: NodeJS.ProcessEnv, homePath: string): string {
  return resolveAbsoluteDirOverride(
    readEnvironmentVariable(env, PRIME_AGENT_AGENT_DIR_ENV),
    primeAgentDefaultAgentDir(homePath)
  )
}

export const PRIME_AGENT_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'prime-agent',
  command: 'prime-agent',
  // The terminal command stays interactive; Chat opens Prime Agent's ACP stdio server.
  args: () => ['--mode', 'acp'],
  env: {},
  dialect: PRIME_AGENT_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('prime-agent')?.loginCommand ?? [],
  // TUI and chats share the agent dir; the installer's launcher pins the same default.
  account: directoryAccountBinding(PRIME_AGENT_AGENT_DIR_ENV, primeAgentDefaultAgentDir),
  // The installer's launcher lands in `$PREFIX/bin` (default `~/.local/bin`).
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // A session lists the account's models and reports the configured default. Prime Agent has no
  // session/delete and reports no commands, so each listing runs in a private folder and keeps
  // its sessions in a disposable `--session-dir`.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    listsOnDemand: true,
    argsInSessionFolder: (folder, args) => [...args, '--session-dir', folder]
  },
  modelConfigFiles: ({ env, homePath }) => {
    const agentDir = primeAgentAgentDir(env, homePath)
    return [
      join(agentDir, 'settings.json'),
      join(agentDir, 'models.json'),
      join(agentDir, 'auth.json'),
      join(homePath, '.prime', 'config.json')
    ]
  },
  skillRoots: loadPrimeAgentSkillRoots,
  instructions: deliverPrimeAgentInstructions,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: PRIME_AGENT_SESSION_HISTORY,
  // No session/delete: sessions opened for tool-free or naming runs would stay in user history.
  keepsEverySession: true,
  toolFreeSessionStoreArgs: async (folder) => ['--session-dir', folder]
}
