import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { TRAE_ACP_DIALECT } from './trae-acp-dialect'
import { deliverTraeInstructions } from './trae-acp-instructions'
import { traeUserLaunchArgs } from './trae-launch-args'
import { parseTraeModelCatalog } from './trae-model-catalog'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { TRAE_TRANSCRIPT_IMPORT } from './trae-transcript-import'

export const TRAE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'trae',
  command: 'traecli',
  args: () => ['acp', 'serve'],
  userLaunchArgs: traeUserLaunchArgs,
  env: {},
  dialect: TRAE_ACP_DIALECT,
  loginCommand: ['traecli', 'login'],
  account: directoryAccountBinding('TRAE_HOME', (homePath) => join(homePath, '.trae')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  minimumVersions: ['0.219.0'],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' },
    reopenReportsEnforcedMode: true,
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['models', '--json'],
    parse: parseTraeModelCatalog,
    listingNamesConfiguredModel: false
  },
  instructions: deliverTraeInstructions,
  compaction: true,
  transcriptImport: TRAE_TRANSCRIPT_IMPORT,
  sessionHistory: {
    rowAgents: ['trae'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args[0] === 'resume' ? ['--resume', ...args.slice(1)] : args, {
        targetless: [],
        markers: ['--resume']
      })
  }
}
