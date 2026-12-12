import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { mistralVibeAccountBinding } from './mistral-vibe-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { connectVibeAppServer } from './vibe-app-server-connection'
import { VIBE_DIALECT } from './vibe-dialect'
import { VIBE_PERMISSION_POLICIES, vibeListedModels } from './vibe-session-options'
import { vibeObject } from './vibe-wire-values'
import { VibeStructuredSessionAdapter } from './vibe-structured-session-adapter'
import { VIBE_TRANSCRIPT_IMPORT } from './vibe-transcript'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

export const MISTRAL_VIBE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'mistral-vibe',
  command: 'vibe-app-server',
  connect: connectVibeAppServer,
  nativeTransport: true,
  nativeGoals: true,
  nativeCheckpoints: true,
  adapter: VibeStructuredSessionAdapter,
  ignoreAgentCommandSetting: true,
  args: () => [],
  // The app server does not accept terminal flags.
  userLaunchArgs: () => [],
  env: {},
  dialect: VIBE_DIALECT,
  loginCommand: agentSessionSetupFor('mistral-vibe')?.loginCommand ?? [],
  account: mistralVibeAccountBinding,
  installDirectories: ({ homePath, env }) => [
    ...(env.UV_TOOL_BIN_DIR ? [env.UV_TOOL_BIN_DIR] : []),
    join(homePath, '.local', 'bin')
  ],
  minimumVersions: ['3.2.1'],
  versionCommand: (command) => command.replace(/vibe-app-server(\.(?:exe|cmd))?$/i, 'vibe$1'),
  permissionModeConfig: {
    values: VIBE_PERMISSION_POLICIES,
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'initialize',
    listsInChatFolder: true,
    listingNamesConfiguredModel: true,
    read: async (_initialized, connection, cwd) => {
      const response = vibeObject(
        await connection.requestSessionFreeExtension('config/read', { cwd })
      )
      return vibeListedModels(vibeObject(response.config))
    }
  },
  modelConfigFiles: ({ env, homePath }) => {
    const home = env.VIBE_HOME || join(homePath, '.vibe')
    return ['config.toml', '.env', 'oidc_tokens.json', 'model_catalog_cache.json'].map((name) =>
      join(home, name)
    )
  },
  instructions: {
    eachStart: true,
    // Explicit additional roots load AGENTS.md even when the working folder is untrusted.
    launch: async ({ text, folder }) => ({
      additionalDirectories: [await folder('AGENTS.md', text)]
    })
  },
  compaction: true,
  compactionInstructions: true,
  transcriptImport: VIBE_TRANSCRIPT_IMPORT,
  historyCatchUp: 'prompt-id',
  sessionHistory: {
    rowAgents: ['mistral-vibe'],
    resumeAgents: ['mistral-vibe'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['--resume']
      })
  }
}
