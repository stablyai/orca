import { join } from 'node:path'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'

export const MISTRAL_VIBE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'mistral-vibe',
  command: 'vibe-acp',
  // The terminal command runs a separate interactive executable.
  ignoreAgentCommandSetting: true,
  args: () => [],
  env: {},
  dialect: { needsModelList: true, probesModelEfforts: 'on-demand' },
  loginCommand: agentSessionSetupFor('mistral-vibe')?.loginCommand ?? [],
  account: directoryAccountBinding('VIBE_HOME', (homePath) => join(homePath, '.vibe')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // Vibe excludes automatic context from titles. The bot owns its shared AGENTS.md.
  instructions: {
    eachStart: true,
    skipVisuals: true,
    launch: async ({ text }) => ({
      promptContext: {
        type: 'resource',
        _meta: { automatic: true },
        resource: { uri: 'orca://bot/instructions.md', mimeType: 'text/markdown', text }
      }
    })
  },
  permissionModeConfig: {
    values: {
      ask: 'ask',
      'accept-edits': 'accept-edits',
      auto: 'smart-approve',
      'full-access': 'auto-approve'
    },
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    listsOnDemand: true
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(env.VIBE_HOME || join(homePath, '.vibe'), 'config.toml')
  ],
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  }
}
