import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { directoryAccountBinding } from './acp-account-binding'
import { deliverCustomAcpInstructions } from './acp-instructions'
import type { AcpLaunchSpec } from './acp-launch-contract'

/** Compiles a user-defined custom ACP connector config into a standard generic AcpLaunchSpec. */
export function buildCustomAcpLaunchSpec(config: CustomAcpAgentConfig): AcpLaunchSpec {
  const fullAccessArgs = config.fullAccessArgs ?? []
  const permissionModes = config.permissionModes
  const icon = customAcpAgentIcon(config)
  return {
    agent: config.id,
    displayName: config.name,
    ...(icon ? { iconUrl: icon.url } : {}),
    ...(icon?.monochrome ? { iconMonochrome: true as const } : {}),
    custom: true,
    command: config.command,
    ignoreAgentCommandSetting: true,
    args: ({ fullAccess }) => [
      ...config.args,
      ...(fullAccess && !permissionModes ? fullAccessArgs : [])
    ],
    env: config.env ?? {},
    dialect: GENERIC_ACP_DIALECT,
    loginCommand: config.loginCommand ?? [],
    account: directoryAccountBinding(
      process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
      (homePath) => homePath
    ),
    installDirectories: () => [],
    ...(permissionModes ? { permissionModeConfig: { values: permissionModes } } : {}),
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      listsOnDemand: true
    },
    keepsEverySession: true,
    instructions: deliverCustomAcpInstructions,
    instructionsInWorkspace: true,
    transcriptImport: null,
    sessionHistory: {
      rowAgents: [],
      rowSessionId: (link) => link.handle.nativeId,
      parseResumeArgs: () => null
    }
  }
}
