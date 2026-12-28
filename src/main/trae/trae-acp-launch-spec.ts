import { join } from 'node:path'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { isPlainRecord } from '#shared/validation/plain-record'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import {
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { TRAE_ACP_DIALECT } from './trae-acp-dialect'
import { parseTraeModelListing } from './trae-model-listing'

const account = directoryAccountBinding('TRAE_HOME', (home) => join(home, '.trae'))

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'traecli',
  args: () => ['acp', 'serve'],
  // Keep wrapper paths, but never let terminal flags change the pinned account or bypass approvals.
  commandSettingArgs: (args) => {
    const firstFlag = args.findIndex((arg) => arg.startsWith('-'))
    return firstFlag === -1 ? [...args] : args.slice(0, firstFlag)
  },
  env: { RUST_LOG: 'error' },
  dialect: TRAE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('trae')?.loginCommand ?? [],
  account: {
    ...account,
    environment: (home, env) => {
      const pinned = account.environment(home, {})
      return overlayEnvironmentVariables(
        env,
        { ...pinned, TRAECLI_HOME: join(pinned.TRAE_HOME, 'cli') },
        process.platform
      )
    }
  },
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' },
    checkAutoOffered: true,
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    parse: parseTraeModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env }) => (env.TRAE_HOME ? [join(env.TRAE_HOME, 'traecli.toml')] : []),
  instructions: {
    eachStart: false,
    launch: async ({ text }) => ({
      appendSystemPrompt: text,
      takesSessionMeta: (initialized) =>
        isPlainRecord(initialized.agentCapabilities?.sessionCapabilities?.systemPrompt)
    })
  },
  keepsEverySession: true,
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['trae'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) => {
      const resume = resumeInvocationFromOptions(args, {
        targetless: ['--last'],
        markers: ['--resume', 'resume']
      })
      return args[0] === 'resume' && args.length === 1
        ? { target: null, opensPicker: true }
        : titleSearchResumeAsTargetless(resume)
    }
  }
}
