import { join } from 'node:path'
import { MUSE_ACP_DIALECT } from '../acp/acp-dialects/muse-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deliverMuseBotInstructions } from './muse-bot-instructions'

export const MUSE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'muse',
  command: 'muse',
  args: () => ['acp'],
  // Otherwise Muse's own model reviews each action under Ask and the person never sees the request
  // (checked live on 1.5.5).
  env: { MUSE_DISABLE_APPROVAL_JUDGE: '1' },
  dialect: MUSE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('muse')?.loginCommand ?? [],
  // Pin the session store while keeping Muse's own credential and config discovery.
  account: directoryAccountBinding('XDG_DATA_HOME', (homePath) =>
    join(homePath, '.local', 'share')
  ),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  minimumVersions: ['1.4.25'],
  permissionModeConfig: { values: { ask: 'promptUnmatched', 'full-access': 'allowAll' } },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    argsInSessionFolder: (_folder, args) => [...args, '--no-session-log']
  },
  keepsEverySession: true,
  // Muse keeps the rules it read at session/new; a reopen ignores changed ones (checked live on 1.5.5).
  instructions: { eachStart: false, launch: deliverMuseBotInstructions },
  instructionsInWorkspace: true,
  compaction: true,
  transcriptImport: null,
  sessionHistory: {
    rowAgents: ['muse'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      args[0] === 'resume' ? { target: args[1] && !args[1].startsWith('-') ? args[1] : null } : null
  }
}
