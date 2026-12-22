import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { parseTraeModelListing } from './trae-model-listing'

const queueMeta = lazyZodSchema(() =>
  z.object({
    trae: z.object({
      queueStatus: z
        .object({
          state: z.string().min(1),
          position: z.number().int().nonnegative().nullish().catch(undefined)
        })
        .nullable()
    })
  })
)

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'traecli',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: {
    promptScopedMessageIds: true,
    queueActivity(meta) {
      const parsed = queueMeta.safeParse(meta)
      if (!parsed.success) {
        return undefined
      }
      const status = parsed.data.trae.queueStatus
      if (status?.state !== 'queued' && status?.state !== 'waiting') {
        return null
      }
      return status.position == null ? 'Queued by Trae…' : `Trae queue position: ${status.position}`
    }
  },
  loginCommand: agentSessionSetupFor('trae')?.loginCommand ?? [],
  account: directoryAccountBinding('TRAE_HOME', (home) => join(home, '.trae')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' },
    checkAutoOffered: true
  },
  // TRAE cannot delete disposable ACP sessions. List from the account without opening one.
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    parse: parseTraeModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(env.TRAE_HOME || join(homePath, '.trae'), 'traecli.toml')
  ],
  instructions: {
    eachStart: false,
    launch: async ({ text }) => ({ appendSystemPrompt: text })
  },
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['trae'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['--last'],
        markers: ['--resume', 'resume']
      })
  }
}
