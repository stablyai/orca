import { join } from 'node:path'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'

export const FREEHAND_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'freehand',
  command: 'freehand',
  args: () => ['acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: ['freehand', 'login'],
  account: directoryAccountBinding('FREEHAND_HOME', (homePath) => join(homePath, '.freehand')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  minimumVersions: ['0.1.4'],
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'Freehand uses the model configured in its profile and exposes no ACP model selector.'
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}
