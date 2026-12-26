import { realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { mistralVibeAccountBinding } from './mistral-vibe-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { connectVibeAppServer } from './vibe-app-server-connection'
import { VIBE_DIALECT } from './vibe-dialect'
import { VIBE_PERMISSION_POLICIES, vibeListedModels } from './vibe-session-options'
import { vibeObject } from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { VibeStructuredSessionAdapter } from './vibe-structured-session-adapter'
import { VIBE_TRANSCRIPT_IMPORT } from '../native-chat/transcript-history/mistral-vibe/vibe-transcript'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { expandLeadingHomePath } from '../filesystem/home-path-expansion'

async function catalogDirectory(directory: string, home: string): Promise<string> {
  const absolute = resolve(home, expandLeadingHomePath(directory, home))
  return realpath(absolute).catch(() => absolute)
}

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
  modelConfigFiles: async ({ env, homePath, directory }) => {
    const [home, project] = await Promise.all([
      catalogDirectory(env.VIBE_HOME || join(homePath, '.vibe'), homePath),
      catalogDirectory(directory, homePath)
    ])
    const files = [
      'config.toml',
      '.env',
      'oidc_tokens.json',
      'model_catalog_cache.json',
      'trusted_folders.toml'
    ].map((name) => join(home, name))
    const stop = dirname(home)
    for (let folder = project; relative(stop, folder); folder = dirname(folder)) {
      const file = join(folder, '.vibe', 'config.toml')
      if ((await stat(file).catch(() => undefined))?.isFile()) {
        files.push(file)
        break
      }
      if (dirname(folder) === folder) {
        break
      }
    }
    return files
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
